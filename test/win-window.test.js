const { test } = require("node:test");
const assert = require("node:assert/strict");
const winWindow = require("../app/win-window");

function createMockBackend(initial = [], config = {}) {
  const windows = new Map();
  const calls = [];
  let foreground = null;
  let clock = 0;
  let nextPid = 100;

  function add(spec) {
    const win = {
      hwnd: String(spec.hwnd),
      pid: spec.pid ?? nextPid++,
      process: spec.process ?? "app.exe",
      title: spec.title ?? "Window",
      className: spec.className ?? "MockWindow",
      rect: spec.rect ?? { x: 10, y: 20, width: 800, height: 600 },
      extendedRect: spec.extendedRect,
      visible: spec.visible ?? true,
      minimized: spec.minimized ?? false,
      maximized: spec.maximized ?? false,
      alive: spec.alive ?? true,
      ignoreClose: spec.ignoreClose ?? false,
      elevated: spec.elevated ?? false,
    };
    windows.set(win.hwnd, win);
    if (spec.foreground) foreground = win.hwnd;
    return win;
  }

  initial.forEach(add);

  const backend = {
    supported: config.supported ?? true,
    reason: config.reason,
    calls,
    add,
    remove(hwnd) {
      windows.delete(String(hwnd));
    },
    setForeground(hwnd) {
      foreground = hwnd === null ? null : String(hwnd);
    },
    getForegroundWindow() {
      calls.push(["getForegroundWindow"]);
      return foreground;
    },
    enumWindows() {
      calls.push(["enumWindows"]);
      return [...windows.keys()];
    },
    isWindowVisible(hwnd) {
      const win = windows.get(String(hwnd));
      return Boolean(win && win.visible);
    },
    getWindowText(hwnd) {
      const win = windows.get(String(hwnd));
      return win ? win.title : "";
    },
    getClassName(hwnd) {
      const win = windows.get(String(hwnd));
      return win ? win.className : "";
    },
    getWindowRect(hwnd) {
      const win = windows.get(String(hwnd));
      return win ? win.rect : null;
    },
    getExtendedFrameBounds(hwnd) {
      const win = windows.get(String(hwnd));
      if (!win) return null;
      if (win.extendedRect === false) return null;
      return win.extendedRect || null;
    },
    getWindowPid(hwnd) {
      const win = windows.get(String(hwnd));
      return win ? win.pid : 0;
    },
    getProcessName(pid) {
      for (const win of windows.values()) {
        if (win.pid === pid) return win.process;
      }
      return "";
    },
    isProcessElevated: config.detectElevated
      ? (pid) => {
          for (const win of windows.values()) {
            if (win.pid === pid) return Boolean(win.elevated);
          }
          return false;
        }
      : undefined,
    isIconic(hwnd) {
      const win = windows.get(String(hwnd));
      return Boolean(win && win.minimized);
    },
    isZoomed(hwnd) {
      const win = windows.get(String(hwnd));
      return Boolean(win && win.maximized);
    },
    isWindow(hwnd) {
      const win = windows.get(String(hwnd));
      return Boolean(win && win.alive);
    },
    showWindow(hwnd, cmd) {
      calls.push(["showWindow", String(hwnd), cmd]);
      const win = windows.get(String(hwnd));
      if (!win) return false;
      if (cmd === 9) win.minimized = false;
      if (cmd === 3) win.maximized = true;
      if (cmd === 6) win.minimized = true;
      return true;
    },
    setForegroundWindow(hwnd) {
      calls.push(["setForegroundWindow", String(hwnd)]);
      if (config.focusFails) return false;
      const win = windows.get(String(hwnd));
      if (!win) return false;
      foreground = win.hwnd;
      return true;
    },
    postMessage(hwnd, msg, wParam, lParam) {
      calls.push(["postMessage", String(hwnd), msg, wParam, lParam]);
      const win = windows.get(String(hwnd));
      if (!win) return false;
      if (!win.ignoreClose) {
        win.alive = false;
        windows.delete(win.hwnd);
        if (foreground === win.hwnd) foreground = null;
      }
      return true;
    },
  };

  const manager = winWindow.createWindowManager(backend, {
    sleep: async (ms) => {
      clock += ms;
      if (config.onSleep) config.onSleep(backend, clock);
    },
    now: () => clock,
    pollMs: 5,
    focusTimeoutMs: config.focusTimeoutMs ?? 20,
    stateTimeoutMs: config.stateTimeoutMs ?? 20,
    closeTimeoutMs: config.closeTimeoutMs ?? 20,
    waitIntervalMs: 5,
  });

  return { backend, manager, add, windows, calls };
}

test("listWindows filters invisible, untitled and self overlay windows and reads metadata", () => {
  const { manager } = createMockBackend([
    {
      hwnd: 101,
      pid: 1,
      process: "chrome.exe",
      title: "Docs - Chrome",
      className: "Chrome_WidgetWin_1",
      extendedRect: { x: 0, y: 0, width: 1280, height: 720 },
      rect: { x: 0, y: 0, width: 1300, height: 800 },
      foreground: true,
    },
    {
      hwnd: 102,
      pid: 2,
      process: "notepad.exe",
      title: "notes.txt",
      rect: { x: 5, y: 6, width: 400, height: 300 },
      extendedRect: false,
      minimized: true,
    },
    { hwnd: 103, title: "", visible: true },
    { hwnd: 104, title: "Hidden", visible: false },
    { hwnd: 105, process: "electron.exe", title: "Opensky Overlay" },
    { hwnd: 106, process: "proskydive.exe", title: "ProSkydive" },
    {
      hwnd: 107,
      process: "explorer.exe",
      title: "Files",
      maximized: true,
    },
    {
      hwnd: 108,
      process: "code.exe",
      title: "opensky / project",
    },
  ]);

  const list = manager.listWindows();
  assert.deepEqual(
    list.map((w) => w.hwnd),
    ["101", "102", "107", "108"],
  );
  assert.deepEqual(list[0], {
    hwnd: "101",
    pid: 1,
    process: "chrome.exe",
    title: "Docs - Chrome",
    className: "Chrome_WidgetWin_1",
    rect: { x: 0, y: 0, width: 1280, height: 720 },
    minimized: false,
    maximized: false,
    foreground: true,
  });
  assert.deepEqual(list[1].rect, { x: 5, y: 6, width: 400, height: 300 });
  assert.equal(list[1].minimized, true);
  assert.equal(list[1].foreground, false);
  assert.equal(list[2].maximized, true);
});

test("listWindows returns at most 30 windows", () => {
  const initial = Array.from({ length: 35 }, (_, i) => ({
    hwnd: 200 + i,
    title: `Window ${i}`,
  }));
  const { manager } = createMockBackend(initial);
  const list = manager.listWindows();
  assert.equal(list.length, 30);
  assert.equal(list[0].hwnd, "200");
  assert.equal(list[29].hwnd, "229");
});

test("foregroundWindow returns metadata or null when unavailable", () => {
  const { backend, manager } = createMockBackend([
    {
      hwnd: 301,
      pid: 9,
      process: "chrome.exe",
      title: "Front",
      foreground: true,
    },
  ]);
  const fg = manager.foregroundWindow();
  assert.equal(fg.hwnd, "301");
  assert.equal(fg.foreground, true);
  assert.equal(fg.process, "chrome.exe");
  backend.setForeground(null);
  assert.equal(manager.foregroundWindow(), null);
});

test("findWindow matches hwnd, process, title and aliases with priority", () => {
  const { manager } = createMockBackend([
    {
      hwnd: 401,
      process: "chrome.exe",
      title: "Background Chrome",
      minimized: true,
    },
    {
      hwnd: 402,
      process: "chrome.exe",
      title: "Foreground Chrome",
      foreground: true,
    },
    {
      hwnd: 403,
      process: "msedge.exe",
      title: "Edge",
      minimized: true,
    },
    {
      hwnd: 404,
      process: "firefox.exe",
      title: "Firefox",
    },
    {
      hwnd: 405,
      process: "notepad.exe",
      title: "untitled - Notepad",
    },
    {
      hwnd: 406,
      process: "CalculatorApp.exe",
      title: "Calculator",
    },
    {
      hwnd: 407,
      process: "explorer.exe",
      title: "Downloads",
    },
    {
      hwnd: 408,
      process: "code.exe",
      title: "Project - Visual Studio Code",
    },
  ]);

  assert.equal(manager.findWindow("401").hwnd, "401");
  assert.equal(manager.findWindow("chrome").hwnd, "402");
  assert.equal(manager.findWindow("chrome.exe").hwnd, "402");
  assert.equal(manager.findWindow("browser").hwnd, "402");
  assert.equal(manager.findWindow("浏览器").hwnd, "402");
  assert.equal(manager.findWindow("edge").hwnd, "403");
  assert.equal(manager.findWindow("notepad").hwnd, "405");
  assert.equal(manager.findWindow("记事本").hwnd, "405");
  assert.equal(manager.findWindow("calculator").hwnd, "406");
  assert.equal(manager.findWindow("计算器").hwnd, "406");
  assert.equal(manager.findWindow("files").hwnd, "407");
  assert.equal(manager.findWindow("文件").hwnd, "407");
  assert.equal(manager.findWindow("Visual Studio").hwnd, "408");
  assert.equal(manager.findWindow("definitely-not-open"), null);
  assert.equal(manager.findWindow("   "), null);
});

test("findWindow prefers foreground then non-minimized matches", () => {
  const { manager } = createMockBackend([
    { hwnd: 501, process: "msedge.exe", title: "Edge 1", minimized: true },
    { hwnd: 502, process: "chrome.exe", title: "Chrome 1" },
    {
      hwnd: 503,
      process: "chrome.exe",
      title: "Chrome 2",
      minimized: true,
      foreground: true,
    },
  ]);
  assert.equal(manager.findWindow("browser").hwnd, "503");
  assert.equal(manager.findWindow("Chrome").hwnd, "503");
  const second = createMockBackend([
    { hwnd: 601, process: "chrome.exe", title: "Chrome A", minimized: true },
    { hwnd: 602, process: "chrome.exe", title: "Chrome B" },
  ]);
  assert.equal(second.manager.findWindow("chrome").hwnd, "602");
});

test("focusWindow restores minimized window, sets foreground and verifies", async () => {
  const { manager, backend, calls } = createMockBackend([
    {
      hwnd: 701,
      process: "notepad.exe",
      title: "Notes",
      minimized: true,
    },
  ]);
  const result = await manager.focusWindow("notepad");
  assert.equal(result.ok, true);
  assert.equal(result.window.hwnd, "701");
  assert.equal(result.window.minimized, false);
  assert.equal(result.window.foreground, true);
  assert.equal(result.error, undefined);
  assert.deepEqual(
    calls.filter(
      (c) => c[0] === "showWindow" || c[0] === "setForegroundWindow",
    ),
    [
      ["showWindow", "701", 9],
      ["setForegroundWindow", "701"],
    ],
  );
  assert.equal(backend.getForegroundWindow(), "701");
});

test("focusWindow reports not found and focus failure", async () => {
  const missing = createMockBackend([]);
  const notFound = await missing.manager.focusWindow("missing");
  assert.equal(notFound.ok, false);
  assert.match(notFound.error, /Window not found: missing/);

  const failing = createMockBackend(
    [{ hwnd: 801, process: "notepad.exe", title: "Notes" }],
    { focusFails: true },
  );
  const failed = await failing.manager.focusWindow("notepad");
  assert.equal(failed.ok, false);
  assert.equal(failed.window.hwnd, "801");
  assert.match(failed.error, /Failed to focus window/);
});

test("maximizeWindow maximizes target or current foreground window", async () => {
  const { manager, calls } = createMockBackend([
    {
      hwnd: 901,
      process: "notepad.exe",
      title: "Notes",
      foreground: true,
    },
  ]);
  const byQuery = await manager.maximizeWindow("notepad");
  assert.equal(byQuery.ok, true);
  assert.equal(byQuery.window.maximized, true);
  assert.deepEqual(
    calls.filter((c) => c[0] === "showWindow"),
    [["showWindow", "901", 3]],
  );

  const { manager: manager2, calls: calls2 } = createMockBackend([
    {
      hwnd: 902,
      process: "chrome.exe",
      title: "Chrome",
      foreground: true,
    },
  ]);
  const byForeground = await manager2.maximizeWindow();
  assert.equal(byForeground.ok, true);
  assert.equal(byForeground.window.hwnd, "902");
  assert.deepEqual(
    calls2.filter((c) => c[0] === "showWindow"),
    [["showWindow", "902", 3]],
  );

  const missing = await manager.maximizeWindow("unknown");
  assert.equal(missing.ok, false);
  assert.match(missing.error, /Window not found/);
});

test("minimizeWindow minimizes target or current foreground window", async () => {
  const { manager, calls } = createMockBackend([
    {
      hwnd: 1001,
      process: "notepad.exe",
      title: "Notes",
      foreground: true,
    },
  ]);
  const byQuery = await manager.minimizeWindow("notepad");
  assert.equal(byQuery.ok, true);
  assert.equal(byQuery.window.minimized, true);
  assert.deepEqual(
    calls.filter((c) => c[0] === "showWindow"),
    [["showWindow", "1001", 6]],
  );

  const { manager: manager2, calls: calls2 } = createMockBackend([
    { hwnd: 1002, process: "chrome.exe", title: "Chrome", foreground: true },
  ]);
  const byForeground = await manager2.minimizeWindow("");
  assert.equal(byForeground.ok, true);
  assert.equal(byForeground.window.hwnd, "1002");
  assert.deepEqual(
    calls2.filter((c) => c[0] === "showWindow"),
    [["showWindow", "1002", 6]],
  );
});

test("closeWindow sends precise WM_CLOSE and waits for the window to close", async () => {
  const { manager, calls } = createMockBackend([
    { hwnd: 1101, process: "notepad.exe", title: "Notes" },
  ]);
  const result = await manager.closeWindow("notepad");
  assert.equal(result.ok, true);
  assert.equal(result.closed.hwnd, "1101");
  assert.deepEqual(
    calls.filter((c) => c[0] === "postMessage"),
    [["postMessage", "1101", 0x0010, 0, 0]],
  );
});

test("closeWindow rejects empty queries and protected windows", async () => {
  const { manager, calls } = createMockBackend([
    { hwnd: 1201, process: "electron.exe", title: "Opensky" },
    { hwnd: 1202, process: "proskydive.exe", title: "ProSkydive" },
    { hwnd: 1203, process: "code.exe", title: "Project - T3 Code" },
    { hwnd: 1204, process: "notepad.exe", title: "Notes" },
    {
      hwnd: 1205,
      process: "helper.exe",
      title: "Helper",
      className: "ProSkydiveHost",
    },
    {
      hwnd: 1206,
      process: "helper.exe",
      title: "Helper 2",
      className: "OpenskyBar",
    },
  ]);
  for (const query of [undefined, null, "", "   "]) {
    const result = await manager.closeWindow(query);
    assert.equal(result.ok, false);
    assert.equal(result.closed, null);
    assert.match(result.error, /non-empty/);
  }
  for (const query of ["Opensky", "ProSkydive"]) {
    const result = await manager.closeWindow(query);
    assert.equal(result.ok, false);
    assert.equal(result.closed, null);
    assert.match(result.error, /Window not found/);
  }
  for (const query of ["T3 Code", "1203", "1205", "1206"]) {
    const result = await manager.closeWindow(query);
    assert.equal(result.ok, false);
    assert.equal(result.closed, null);
    assert.match(result.error, /Refusing to close protected window/);
  }
  assert.equal(calls.filter((c) => c[0] === "postMessage").length, 0);
  const missing = await manager.closeWindow("missing");
  assert.equal(missing.ok, false);
  assert.match(missing.error, /Window not found: missing/);
});

test("closeWindow reports timeout when window remains open", async () => {
  const { manager, calls } = createMockBackend(
    [
      {
        hwnd: 1301,
        process: "notepad.exe",
        title: "Stubborn",
        ignoreClose: true,
      },
    ],
    { closeTimeoutMs: 15 },
  );
  const result = await manager.closeWindow("notepad");
  assert.equal(result.ok, false);
  assert.equal(result.closed, null);
  assert.match(result.error, /did not close within 15ms/);
  assert.equal(calls.filter((c) => c[0] === "postMessage").length, 1);
});

test("waitForWindow resolves when window appears and null on timeout", async () => {
  let ticks = 0;
  const backend = createMockBackend([], {
    onSleep: (b) => {
      ticks++;
      if (ticks === 2)
        b.add({ hwnd: 1401, process: "notepad.exe", title: "Notes" });
    },
  });
  const found = await backend.manager.waitForWindow("notepad", 100);
  assert.equal(found.hwnd, "1401");

  const timeout = createMockBackend([], {});
  const result = await timeout.manager.waitForWindow("notepad", 25);
  assert.equal(result, null);
  assert.equal(await timeout.manager.waitForWindow("", 10), null);
});

test("windowSummaryText summarizes foreground and visible windows with limit", () => {
  const { manager } = createMockBackend([
    {
      hwnd: 1501,
      pid: 1,
      process: "chrome.exe",
      title: "Chrome",
      foreground: true,
      maximized: true,
    },
    { hwnd: 1502, pid: 2, process: "notepad.exe", title: "Notes" },
    { hwnd: 1503, pid: 3, process: "explorer.exe", title: "Files" },
  ]);
  const text = manager.windowSummaryText(2);
  assert.match(text, /Foreground: "Chrome" \| chrome\.exe \| hwnd=1501/);
  assert.match(text, /Visible windows \(2\):/);
  assert.match(text, /1\. "Chrome"/);
  assert.match(text, /2\. "Notes"/);
  assert.doesNotMatch(text, /"Files"/);
  assert.match(text, /\[foreground, maximized\]/);

  const empty = createMockBackend([]);
  assert.equal(
    empty.manager.windowSummaryText(),
    "Foreground: none\nVisible windows: none",
  );
});

test("marks elevated processes with elevated metadata and [ADMIN/UIPI] flag", () => {
  const { manager } = createMockBackend(
    [
      {
        hwnd: 1601,
        pid: 11,
        process: "admin.exe",
        title: "Admin Tool",
        foreground: true,
        maximized: true,
        elevated: true,
      },
      { hwnd: 1602, pid: 12, process: "normal.exe", title: "Normal Tool" },
    ],
    { detectElevated: true },
  );
  const list = manager.listWindows();
  assert.equal(list[0].elevated, true);
  assert.equal(list[1].elevated, false);
  const text = manager.windowSummaryText(5);
  assert.match(text, /\[ADMIN\/UIPI\]/);
  assert.match(
    text,
    /1\. "Admin Tool"[^\n]*\[foreground, maximized\] \| \[ADMIN\/UIPI\]/,
  );
  assert.doesNotMatch(text.slice(text.indexOf("2.")), /ADMIN\/UIPI/);

  const nonElevated = createMockBackend(
    [
      {
        hwnd: 1603,
        pid: 13,
        process: "app.exe",
        title: "Plain",
        foreground: true,
      },
    ],
    { detectElevated: true },
  );
  const plainList = nonElevated.manager.listWindows();
  assert.equal(plainList[0].elevated, false);
  assert.doesNotMatch(nonElevated.manager.windowSummaryText(), /ADMIN\/UIPI/);
});

test("omits elevated metadata when backend does not expose isProcessElevated", () => {
  const { manager } = createMockBackend([
    {
      hwnd: 1604,
      pid: 14,
      process: "app.exe",
      title: "Plain",
      foreground: true,
    },
  ]);
  const list = manager.listWindows();
  assert.equal("elevated" in list[0], false);
  assert.equal(list[0].elevated, undefined);
  assert.doesNotMatch(manager.windowSummaryText(), /ADMIN\/UIPI/);
});

test("unsupported backend degrades gracefully", async () => {
  const manager = winWindow.createWindowManager({
    supported: false,
    reason: "Window management is not supported on linux.",
  });
  assert.deepEqual(manager.listWindows(), []);
  assert.equal(manager.foregroundWindow(), null);
  assert.equal(manager.findWindow("chrome"), null);
  assert.equal(await manager.waitForWindow("chrome", 5), null);
  assert.equal(manager.windowSummaryText(), "No visible windows.");
  for (const result of [
    await manager.focusWindow("chrome"),
    await manager.maximizeWindow("chrome"),
    await manager.minimizeWindow("chrome"),
    await manager.closeWindow("chrome"),
  ]) {
    assert.equal(result.ok, false);
    assert.match(result.error, /not supported on linux/);
  }
});

test(
  "real Windows smoke: listWindows and foregroundWindow read-only",
  { skip: process.platform !== "win32" },
  () => {
    const windows = winWindow.listWindows();
    assert.ok(Array.isArray(windows));
    assert.ok(windows.length <= 30);
    for (const window of windows) {
      assert.equal(typeof window.hwnd, "string");
      assert.match(window.hwnd, /^\d+$/);
      assert.equal(typeof window.pid, "number");
      assert.equal(typeof window.process, "string");
      assert.equal(typeof window.title, "string");
      assert.ok(window.title.length > 0);
      assert.equal(typeof window.className, "string");
      assert.equal(typeof window.rect, "object");
      assert.equal(typeof window.rect.width, "number");
      assert.equal(typeof window.rect.height, "number");
      assert.equal(typeof window.minimized, "boolean");
      assert.equal(typeof window.maximized, "boolean");
      assert.equal(typeof window.foreground, "boolean");
      assert.equal(typeof window.elevated, "boolean");
    }
    const foreground = winWindow.foregroundWindow();
    if (foreground) {
      assert.equal(typeof foreground.hwnd, "string");
      assert.equal(typeof foreground.title, "string");
      assert.equal(typeof foreground.process, "string");
      assert.equal(foreground.foreground, true);
      assert.equal(typeof foreground.elevated, "boolean");
    }
    const summary = winWindow.windowSummaryText(5);
    assert.equal(typeof summary, "string");
    assert.ok(summary.startsWith("Foreground:"));
  },
);
