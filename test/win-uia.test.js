const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { UiaClient, formatElements } = require("../app/win-uia");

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

test(
  "Windows: compiles helper with csc.exe and snapshots the foreground window",
  { skip: process.platform !== "win32", timeout: 30000 },
  async () => {
    const client = new UiaClient({ timeoutMs: 20000 });
    const snapshot = await client.snapshot({ maxNodes: 120, maxDepth: 6 });
    try {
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
    } finally {
      await client.close();
    }
  },
);
