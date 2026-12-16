const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const {
  UiaClient,
  formatElements,
  matchElementCommand,
  isCustomDrawnProcess,
} = require("../app/win-uia");

function createFakeSpawn(onRequest) {
  const children = [];
  const spawn = (exe, args, options) => {
    const child = new EventEmitter();
    child.exe = exe;
    child.args = args;
    child.options = options;
    child.killed = false;
    child.exitCode = null;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = {
      written: [],
      on() {},
      end() {
        child.stdinEnded = true;
      },
      write(chunk) {
        const text = String(chunk);
        child.stdin.written.push(text);
        for (const line of text.split(/\r?\n/)) {
          if (!line.trim()) continue;
          const request = JSON.parse(line);
          const result = onRequest(request, child, children.length - 1);
          if (result === undefined) continue;
          if (Array.isArray(result)) {
            for (const item of result) child.respond(item);
          } else {
            child.respond(result);
          }
        }
      },
    };
    child.respond = (message) => {
      if (child.exitCode != null) return;
      const raw =
        typeof message === "string" ? message : JSON.stringify(message);
      child.stdout.emit(
        "data",
        Buffer.from(raw.endsWith("\n") ? raw : `${raw}\n`),
      );
    };
    child.crash = (code = 1) => {
      if (child.exitCode != null) return;
      child.exitCode = code;
      child.emit("exit", code, null);
    };
    child.kill = () => {
      if (child.exitCode != null) return;
      child.killed = true;
      child.exitCode = 0;
      child.emit("exit", 0, null);
    };
    children.push(child);
    return child;
  };
  spawn.children = children;
  return spawn;
}

function mockClient(spawn, options = {}) {
  return new UiaClient({
    platform: "win32",
    helperPath: "C:\\fake\\proskydive-uia-helper.exe",
    spawn,
    idleMs: 100000,
    timeoutMs: 1000,
    ...options,
  });
}

test("snapshot sends the expected payload and parses the response", async () => {
  const seen = [];
  const spawn = createFakeSpawn((request) => {
    seen.push(request);
    return {
      id: request.id,
      ok: true,
      hwnd: "123",
      title: "Demo",
      screenWidth: 1920,
      screenHeight: 1080,
      elements: [
        {
          id: 1,
          role: "button",
          name: "OK",
          automationId: "ok",
          rect: { x: 10, y: 20, w: 100, h: 30 },
          norm: { x: 5, y: 18, w: 52, h: 27 },
          enabled: true,
          focusable: true,
          hasFocus: false,
          patterns: ["invoke"],
        },
      ],
    };
  });
  const client = mockClient(spawn);
  const result = await client.snapshot({
    hwnd: "123",
    maxNodes: 50,
    maxDepth: 4,
  });
  assert.equal(result.ok, true);
  assert.equal(result.elements.length, 1);
  assert.deepEqual(seen[0], {
    id: 1,
    cmd: "snapshot",
    hwnd: "123",
    maxNodes: 50,
    maxDepth: 4,
  });
  await client.close();
});

test("matches responses by request id and ignores unknown or late ids", async () => {
  const held = [];
  const spawn = createFakeSpawn((request, child) => {
    if (request.cmd === "snapshot") {
      held.push({ request, child });
      return undefined;
    }
    return { id: request.id, ok: true };
  });
  const client = mockClient(spawn);
  const first = client.snapshot({ hwnd: "1" });
  const second = client.snapshot({ hwnd: "2" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(held.length, 2);
  assert.equal(spawn.children.length, 1);
  const [a, b] = held;
  b.child.respond({ id: 999, ok: true, title: "bogus" });
  b.child.respond({ id: b.request.id, ok: true, title: "second" });
  a.child.respond({ id: a.request.id, ok: true, title: "first" });
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(firstResult.title, "first");
  assert.equal(firstResult.id, 1);
  assert.equal(secondResult.title, "second");
  assert.equal(secondResult.id, 2);
  await client.close();
});

test("times out per request id without cross-talk", async () => {
  const held = [];
  const spawn = createFakeSpawn((request, child) => {
    if (request.cmd === "snapshot") {
      held.push({ request, child });
      return undefined;
    }
    return { id: request.id, ok: true };
  });
  const client = mockClient(spawn, { timeoutMs: 40 });
  const first = client.snapshot({ hwnd: "1" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(held.length, 1);
  assert.deepEqual(await first, { ok: false, error: "timeout" });
  held[0].child.respond({
    id: held[0].request.id,
    ok: true,
    title: "late",
  });
  const second = client.snapshot({ hwnd: "2" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(held.length, 2);
  held[1].child.respond({
    id: held[1].request.id,
    ok: true,
    title: "fresh",
  });
  const secondResult = await second;
  assert.equal(secondResult.title, "fresh");
  assert.equal(secondResult.id, held[1].request.id);
  await client.close();
});

test("rebuilds the helper process after a crash", async () => {
  const spawn = createFakeSpawn((request, child) => {
    if (request.hwnd === "crash") {
      setImmediate(() => child.crash(1));
      return undefined;
    }
    return { id: request.id, ok: true, hwnd: request.hwnd, elements: [] };
  });
  const client = mockClient(spawn);
  const failed = await client.snapshot({ hwnd: "crash" });
  assert.deepEqual(failed, { ok: false, error: "helper_crashed" });
  assert.equal(spawn.children.length, 1);
  const okResult = await client.snapshot({ hwnd: "ok" });
  assert.equal(okResult.ok, true);
  assert.equal(okResult.hwnd, "ok");
  assert.equal(spawn.children.length, 2);
  await client.close();
});

test("closes an idle helper process and restarts on demand", async () => {
  const spawn = createFakeSpawn((request) => ({
    id: request.id,
    ok: true,
    hwnd: request.hwnd,
    elements: [],
  }));
  const client = mockClient(spawn, { idleMs: 25 });
  await client.snapshot({ hwnd: "1" });
  assert.equal(spawn.children.length, 1);
  assert.equal(spawn.children[0].killed, false);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(spawn.children[0].killed, true);
  await client.snapshot({ hwnd: "2" });
  assert.equal(spawn.children.length, 2);
  await client.close();
});

test("formatElements renders compact #N lines and truncates to maxChars", () => {
  const snapshot = {
    ok: true,
    elements: [
      {
        id: 1,
        role: "button",
        name: 'Say "hi"',
        automationId: "say",
        enabled: true,
        hasFocus: false,
      },
      {
        id: 2,
        role: "edit",
        name: "Search",
        automationId: "search",
        value: "hello world",
        enabled: true,
        hasFocus: true,
      },
      {
        id: 3,
        role: "button",
        name: "Off",
        automationId: "",
        enabled: false,
        hasFocus: false,
      },
      {
        id: 4,
        role: "edit",
        name: "",
        automationId: "box",
        value: "",
        enabled: true,
        hasFocus: false,
      },
    ],
  };
  const text = formatElements(snapshot);
  assert.match(text, /^#1 button "Say \\"hi\\""/);
  assert.match(text, /#2 edit "Search" = "hello world" \*/);
  assert.match(text, /#3 button "Off" \(disabled\)/);
  assert.match(text, /#4 edit #box/);
  const truncated = formatElements(snapshot, 20);
  assert.ok(truncated.length <= 20);
  assert.equal(formatElements(snapshot, 0), "");
  assert.equal(formatElements({ ok: false, unsupported: true }), "");
  assert.equal(formatElements(null), "");
  const client = new UiaClient({ platform: "linux" });
  assert.equal(client.formatElements(snapshot, 20), truncated);
});

test("formatElements flags elevated snapshots with a leading [ADMIN/UIPI] header", () => {
  const base = {
    ok: true,
    elements: [{ id: 1, role: "button", name: "OK", enabled: true }],
  };
  const normal = formatElements({ ...base, elevated: false });
  assert.doesNotMatch(normal, /ADMIN\/UIPI/);
  assert.match(normal, /^#1 button "OK"$/);
  const elevated = formatElements({ ...base, elevated: true });
  assert.match(elevated, /^\[ADMIN\/UIPI\] Elevated window: .+ administrator/);
  assert.match(elevated, /#1 button "OK"$/);
  assert.ok(elevated.length <= 1800);
  const clipped = formatElements({ ...base, elevated: true }, 40);
  assert.ok(clipped.length <= 40);
  assert.ok(clipped.startsWith("[ADMIN/UIPI]"));
  const headerOnly = formatElements(
    { ok: true, elevated: true, elements: [] },
    1800,
  );
  assert.match(headerOnly, /^\[ADMIN\/UIPI\]/);
  assert.equal(headerOnly.split("\n").length, 1);
});

test("degrades gracefully on non-Windows platforms and compile failures", async () => {
  let spawnCalls = 0;
  const spawn = () => {
    spawnCalls++;
    throw new Error("should not spawn");
  };
  const linuxClient = new UiaClient({ platform: "linux", spawn });
  assert.deepEqual(await linuxClient.snapshot(), {
    ok: false,
    unsupported: true,
  });
  assert.deepEqual(await linuxClient.invoke({ hwnd: "1", element: 1 }), {
    ok: false,
    unsupported: true,
  });
  assert.deepEqual(
    await linuxClient.setValue({ hwnd: "1", element: 1, text: "x" }),
    { ok: false, unsupported: true },
  );
  assert.equal(spawnCalls, 0);
  await linuxClient.close();

  const brokenClient = new UiaClient({
    platform: "win32",
    spawn,
    compileHelper: async () => {
      throw new Error("csc failed");
    },
  });
  assert.deepEqual(await brokenClient.snapshot(), {
    ok: false,
    unsupported: true,
  });
  assert.equal(spawnCalls, 0);
  await brokenClient.close();
});

test("preload boots the resident helper once and degrades gracefully", async () => {
  const spawn = createFakeSpawn((request) => ({
    id: request.id,
    ok: true,
    hwnd: request.hwnd,
    elements: [],
  }));
  const linuxClient = new UiaClient({ platform: "linux", spawn });
  assert.equal(await linuxClient.preload(), false);
  assert.equal(spawn.children.length, 0);
  await linuxClient.close();

  const client = mockClient(spawn);
  const [first, second] = await Promise.all([
    client.preload(),
    client.preload(),
  ]);
  assert.equal(first, true);
  assert.equal(second, true);
  assert.equal(spawn.children.length, 1);
  const snap = await client.snapshot({ hwnd: "7" });
  assert.equal(snap.ok, true);
  assert.equal(
    spawn.children.length,
    1,
    "snapshot must reuse the resident helper",
  );
  await client.close();

  const broken = new UiaClient({
    platform: "win32",
    spawn,
    compileHelper: async () => {
      throw new Error("csc failed");
    },
  });
  assert.equal(await broken.preload(), false);
  assert.equal(spawn.children.length, 1, "failed preload must not spawn");
  await broken.close();
});

test("custom-drawn blacklist short-circuits snapshot and warmup", async () => {
  const spawn = createFakeSpawn((request) => ({
    id: request.id,
    ok: true,
    hwnd: request.hwnd,
    elements: [],
  }));
  const client = mockClient(spawn);
  for (const name of [
    "wechat.exe",
    "WeChat",
    "C:\\Apps\\Weixin.exe",
    "qq.exe",
    "QQ",
  ]) {
    assert.deepEqual(
      await client.snapshot({ hwnd: "1", processName: name }),
      { ok: false, skipped: "custom_drawn" },
      name,
    );
  }
  assert.equal(spawn.children.length, 0, "blacklisted windows must not spawn");
  assert.equal(await client.warmup("9", { processName: "wechat.exe" }), false);
  assert.equal(client.getCachedSnapshot("9"), null);
  assert.equal(isCustomDrawnProcess("weixin"), true);
  assert.equal(isCustomDrawnProcess("notepad.exe"), false);
  assert.equal(isCustomDrawnProcess(""), false);
  const allowed = await client.snapshot({
    hwnd: "1",
    processName: "chrome.exe",
  });
  assert.equal(allowed.ok, true);
  assert.equal(spawn.children.length, 1);
  await client.close();
});

test("warmup dedupes concurrent fetches, caches and invalidates", async () => {
  const held = [];
  const snapshotResponse = {
    ok: true,
    hwnd: "77",
    title: "Demo",
    elements: [
      {
        id: 1,
        role: "button",
        name: "Send",
        enabled: true,
        patterns: ["invoke"],
      },
    ],
  };
  const spawn = createFakeSpawn((request, child) => {
    if (request.cmd === "snapshot") {
      held.push({ request, child });
      if (held.length > 1)
        child.respond({ ...snapshotResponse, id: request.id });
      return undefined;
    }
    return { id: request.id, ok: true };
  });
  const client = mockClient(spawn, { cacheTtlMs: 30000 });
  const first = client.warmup("77");
  const second = client.warmup("77");
  assert.equal(second, first, "concurrent warmups must share one promise");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(held.length, 1, "concurrent warmups must fetch once");
  held[0].child.respond({ ...snapshotResponse, id: held[0].request.id });
  assert.equal(await first, true);
  assert.equal(await second, true);
  const cached = client.getCachedSnapshot("77");
  assert.ok(cached && cached.ok === true);
  assert.equal(cached.hwnd, "77");
  assert.equal(client.getCachedSnapshot("unknown"), null);

  const invoke = await client.invoke({ hwnd: "77", element: 1 });
  assert.equal(invoke.ok, true);
  assert.equal(
    client.getCachedSnapshot("77"),
    null,
    "successful invokes must invalidate the cache",
  );

  assert.equal(await client.warmup("77"), true);
  assert.ok(client.getCachedSnapshot("77"));
  client.invalidateCache("77");
  assert.equal(client.getCachedSnapshot("77"), null);
  client.invalidateCache();
  assert.equal(client.cache.size, 0);
  await client.close();
});

test("getCachedSnapshot honors TTL and per-call maxAgeMs", async () => {
  const spawn = createFakeSpawn((request) => ({
    id: request.id,
    ok: true,
    hwnd: request.hwnd,
    elements: [],
  }));
  const client = mockClient(spawn, { cacheTtlMs: 40 });
  assert.equal(await client.warmup("42"), true);
  assert.ok(client.getCachedSnapshot("42"));
  assert.ok(client.getCachedSnapshot("42", 1000));
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(client.getCachedSnapshot("42"), null);
  assert.equal(client.getCachedSnapshot("42", 10), null);
  assert.equal(await client.warmup("42"), true, "expired entries refetch");
  const snapshotWrites = spawn.children[0].stdin.written.filter((chunk) =>
    chunk.includes('"cmd":"snapshot"'),
  ).length;
  assert.equal(snapshotWrites, 2);
  assert.equal(await client.warmup("42"), true, "fresh entries do not refetch");
  assert.equal(
    spawn.children[0].stdin.written.filter((chunk) =>
      chunk.includes('"cmd":"snapshot"'),
    ).length,
    2,
  );
  await client.close();
});

test("warmup fails softly on snapshot errors and non-Windows platforms", async () => {
  const spawn = createFakeSpawn((request) => ({
    id: request.id,
    ok: false,
    error: "window_not_found",
  }));
  const client = mockClient(spawn);
  assert.equal(await client.warmup("5"), false);
  assert.equal(client.getCachedSnapshot("5"), null);
  await client.close();

  const linuxClient = new UiaClient({ platform: "linux" });
  assert.equal(await linuxClient.warmup("5"), false);
  assert.equal(await linuxClient.preload(), false);
  assert.equal(linuxClient.getCachedSnapshot("5"), null);
  await linuxClient.close();
});

test("matchElementCommand hits a unique enabled interactive control", () => {
  const snapshot = {
    ok: true,
    elements: [
      {
        id: 1,
        role: "edit",
        name: "Message",
        enabled: true,
        patterns: ["value"],
      },
      {
        id: 2,
        role: "button",
        name: "发送",
        enabled: true,
        patterns: ["invoke"],
      },
      {
        id: 3,
        role: "button",
        name: "Send",
        enabled: true,
        patterns: ["invoke"],
      },
      { id: 4, role: "text", name: "发送", enabled: true, patterns: [] },
      {
        id: 5,
        role: "button",
        name: "刷新页面",
        enabled: false,
        patterns: ["invoke"],
      },
    ],
  };
  assert.deepEqual(matchElementCommand("点击发送", snapshot), {
    action: "click_element",
    element: 2,
    name: "发送",
    role: "button",
  });
  assert.deepEqual(matchElementCommand("点一下发送按钮", snapshot), {
    action: "click_element",
    element: 2,
    name: "发送",
    role: "button",
  });
  assert.deepEqual(
    matchElementCommand("帮我点击保存", {
      ok: true,
      elements: [
        {
          id: 8,
          role: "button",
          name: "保存",
          enabled: true,
          patterns: ["invoke"],
        },
      ],
    }),
    {
      action: "click_element",
      element: 8,
      name: "保存",
      role: "button",
    },
  );
  assert.deepEqual(matchElementCommand("click send", snapshot), {
    action: "click_element",
    element: 3,
    name: "Send",
    role: "button",
  });
  assert.deepEqual(matchElementCommand("Click Send!", snapshot), {
    action: "click_element",
    element: 3,
    name: "Send",
    role: "button",
  });
  assert.deepEqual(matchElementCommand("opensky click send", snapshot), {
    action: "click_element",
    element: 3,
    name: "Send",
    role: "button",
  });
  assert.deepEqual(
    matchElementCommand("press submit", {
      ok: true,
      elements: [
        {
          id: 9,
          role: "button",
          name: "Submit",
          enabled: true,
          patterns: ["invoke"],
        },
      ],
    }),
    { action: "click_element", element: 9, name: "Submit", role: "button" },
  );
  assert.deepEqual(
    matchElementCommand("click refresh", {
      ok: true,
      elements: [
        {
          id: 10,
          role: "button",
          name: "Refresh",
          enabled: true,
          patterns: ["invoke"],
        },
      ],
    }),
    { action: "click_element", element: 10, name: "Refresh", role: "button" },
  );
  assert.deepEqual(
    matchElementCommand("点刷新", {
      ok: true,
      elements: [
        {
          id: 7,
          role: "button",
          name: "刷新页面",
          enabled: true,
          patterns: ["invoke"],
        },
        {
          id: 8,
          role: "button",
          name: "保存",
          enabled: true,
          patterns: ["invoke"],
        },
      ],
    }),
    {
      action: "click_element",
      element: 7,
      name: "刷新页面",
      role: "button",
    },
  );
  assert.equal(
    matchElementCommand("点刷新", snapshot),
    null,
    "disabled controls must never be clicked",
  );
});

test("matchElementCommand rejects ambiguous, compound and non-click utterances", () => {
  const snapshot = {
    ok: true,
    elements: [
      {
        id: 2,
        role: "button",
        name: "发送",
        enabled: true,
        patterns: ["invoke"],
      },
      {
        id: 3,
        role: "button",
        name: "Send",
        enabled: true,
        patterns: ["invoke"],
      },
    ],
  };
  assert.equal(
    matchElementCommand("click send", {
      ok: true,
      elements: [
        {
          id: 1,
          role: "button",
          name: "Send",
          enabled: true,
          patterns: ["invoke"],
        },
        {
          id: 2,
          role: "button",
          name: "send",
          enabled: true,
          patterns: ["invoke"],
        },
      ],
    }),
    null,
    "ambiguous matches must never click",
  );
  assert.equal(matchElementCommand("点击不存在", snapshot), null);
  assert.equal(matchElementCommand("点击发送然后点击保存", snapshot), null);
  assert.equal(matchElementCommand("click send and save", snapshot), null);
  assert.equal(matchElementCommand("click send then copy", snapshot), null);
  assert.equal(
    matchElementCommand("请帮我点击一下屏幕上面的发送按钮", snapshot),
    null,
    "long utterances belong to the LLM",
  );
  assert.equal(matchElementCommand("打开浏览器", snapshot), null);
  assert.equal(matchElementCommand("click", snapshot), null);
  assert.equal(matchElementCommand("点击它", snapshot), null);
  assert.equal(matchElementCommand("", snapshot), null);
  assert.equal(matchElementCommand("click send", null), null);
  assert.equal(matchElementCommand("click send", { ok: false }), null);
});

test("default singleton exports expose warm-tree and L0 APIs", () => {
  const uia = require("../app/win-uia");
  for (const key of [
    "preload",
    "warmup",
    "getCachedSnapshot",
    "invalidateCache",
    "matchElementCommand",
  ]) {
    assert.equal(typeof uia[key], "function", key);
  }
});

test(
  "Windows: compiles helper with csc.exe and snapshots the foreground window",
  { skip: process.platform !== "win32", timeout: 60000 },
  async () => {
    const client = new UiaClient({ timeoutMs: 20000 });
    const preloaded = await client.preload();
    try {
      assert.equal(
        preloaded,
        true,
        "preload should compile and boot the resident helper",
      );
      const snapshot = await client.snapshot({ maxNodes: 200, maxDepth: 14 });
      assert.equal(
        snapshot.unsupported,
        undefined,
        snapshot.error || "helper unsupported",
      );
      assert.equal(snapshot.ok, true, JSON.stringify(snapshot));
      assert.equal(typeof snapshot.hwnd, "string");
      assert.ok(snapshot.screenWidth > 0 && snapshot.screenHeight > 0);
      assert.equal(typeof snapshot.elevated, "boolean");
      assert.ok(Array.isArray(snapshot.elements));
      for (const element of snapshot.elements) {
        assert.ok(Number.isInteger(element.id) && element.id >= 1);
        assert.equal(typeof element.role, "string");
        assert.ok(element.rect && element.norm);
        assert.ok(element.norm.x >= 0 && element.norm.x <= 1000);
        assert.ok(element.norm.y >= 0 && element.norm.y <= 1000);
      }
      const warmed = await client.warmup(snapshot.hwnd);
      assert.equal(warmed, true, "warmup should cache a fresh snapshot");
      const cached = client.getCachedSnapshot(snapshot.hwnd);
      assert.ok(cached && cached.ok === true);
      assert.equal(cached.hwnd, snapshot.hwnd);
      assert.ok(Array.isArray(cached.elements));
      client.invalidateCache(snapshot.hwnd);
      assert.equal(client.getCachedSnapshot(snapshot.hwnd), null);
    } finally {
      await client.close();
    }
  },
);
