const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const cdp = require("../app/browser-cdp");
const { BrowserCdpClient, managedBrowserArgs, formatDomElements } = cdp;

function createMockSocket(handler) {
  const sockets = [];
  class MockWebSocket extends EventEmitter {
    static OPEN = 1;
    constructor(url) {
      super();
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      sockets.push(this);
      setImmediate(() => {
        if (this.readyState === 0) {
          this.readyState = 1;
          this.emit("open");
        }
      });
    }
    send(raw) {
      const message = JSON.parse(raw);
      this.sent.push(message);
      const reply = (result, error) => {
        const payload = { id: message.id };
        if (error) payload.error = error;
        else payload.result = result;
        this.emit("message", Buffer.from(JSON.stringify(payload)));
      };
      handler(message, this, reply);
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.emit("close");
    }
  }
  return { MockWebSocket, sockets };
}

function createClient(handler, options = {}) {
  const { MockWebSocket, sockets } = createMockSocket(handler);
  const client = new BrowserCdpClient({
    endpoint: "ws://127.0.0.1:9222/devtools/page/page-1",
    WebSocket: MockWebSocket,
    readFile: async () => {
      throw new Error("ENOENT");
    },
    fetch: async () => {
      throw new Error("no fetch");
    },
    ...options,
  });
  return { client, sockets, MockWebSocket };
}

function defaultHandler(overrides = {}) {
  return (message, ws, reply) => {
    if (message.method === "Page.navigate") {
      return reply({ frameId: "frame-1" });
    }
    if (message.method === "Runtime.evaluate") {
      if (message.params.expression.includes("__proskydiveSnapshotCollect")) {
        if (overrides.snapshot) {
          return reply({
            result: { type: "object", value: overrides.snapshot },
          });
        }
        return reply({
          result: {
            type: "object",
            value: {
              url: "https://example.com",
              title: "Example",
              elements: [
                { id: "1", tag: "button", text: "搜索" },
                { id: "2", tag: "input", text: "搜索框", type: "text" },
              ],
            },
          },
        });
      }
      if (message.params.expression.includes("__proskydiveResolveTarget")) {
        const value = overrides.resolve
          ? overrides.resolve(message.params.expression)
          : { ok: true, x: 120, y: 80 };
        return reply({ result: { type: "object", value } });
      }
    }
    return reply({});
  };
}

test("managedBrowserArgs returns hardened remote debugging flags", () => {
  assert.deepEqual(managedBrowserArgs(9333, "C:\\tmp\\profile"), [
    "--start-maximized",
    "--remote-debugging-port=9333",
    "--remote-debugging-address=127.0.0.1",
    "--user-data-dir=C:\\tmp\\profile",
    "--no-first-run",
  ]);
  assert.equal(managedBrowserArgs()[1], "--remote-debugging-port=9222");
});

test("discoverEndpoint reads Chrome DevToolsActivePort first", async () => {
  const reads = [];
  const client = new BrowserCdpClient({
    localAppData: "C:\\Users\\demo\\AppData\\Local",
    ports: [9222],
    readFile: async (file) => {
      reads.push(file);
      if (file.includes("Chrome")) {
        return "9333\n/devtools/browser/browser-1\n";
      }
      throw new Error("ENOENT");
    },
    fetch: async () => {
      throw new Error("should not probe HTTP");
    },
    WebSocket: class {},
  });
  const endpoint = await client.discoverEndpoint();
  assert.equal(endpoint, "ws://127.0.0.1:9333/devtools/browser/browser-1");
  assert.equal(reads.length, 1);
  assert.match(
    reads[0],
    /Google[\\/]Chrome[\\/]User Data[\\/]DevToolsActivePort$/,
  );
});

test("discoverEndpoint falls back to Edge DevToolsActivePort", async () => {
  const client = new BrowserCdpClient({
    localAppData: "C:\\Users\\demo\\AppData\\Local",
    ports: [9222],
    readFile: async (file) => {
      if (file.includes("Microsoft")) {
        return "9444\n/devtools/browser/edge-browser\n";
      }
      throw new Error("ENOENT");
    },
    fetch: async () => {
      throw new Error("should not probe HTTP");
    },
    WebSocket: class {},
  });
  assert.equal(
    await client.discoverEndpoint(),
    "ws://127.0.0.1:9444/devtools/browser/edge-browser",
  );
});

test("discoverEndpoint probes 9222 then 9223 and rejects non-loopback targets", async () => {
  const requested = [];
  const client = new BrowserCdpClient({
    localAppData: "C:\\Users\\demo\\AppData\\Local",
    ports: [9222, 9223],
    readFile: async () => {
      throw new Error("ENOENT");
    },
    fetch: async (url) => {
      requested.push(url);
      if (url.includes(":9222/")) {
        return {
          ok: true,
          async json() {
            return [
              {
                id: "bad",
                type: "page",
                webSocketDebuggerUrl: "ws://10.0.0.5:9222/devtools/page/bad",
              },
            ];
          },
        };
      }
      return {
        ok: true,
        async json() {
          return [
            {
              id: "good",
              type: "page",
              webSocketDebuggerUrl: "ws://127.0.0.1:9223/devtools/page/good",
            },
          ];
        },
      };
    },
    WebSocket: class {},
  });
  assert.equal(
    await client.discoverEndpoint(),
    "ws://127.0.0.1:9223/devtools/page/good",
  );
  assert.deepEqual(requested, [
    "http://127.0.0.1:9222/json/list",
    "http://127.0.0.1:9223/json/list",
  ]);
});

test("discoverEndpoint returns null quickly when nothing is reachable", async () => {
  const { client } = createClient(defaultHandler(), {
    endpoint: null,
    ports: [9222],
  });
  const started = Date.now();
  assert.equal(await client.discoverEndpoint(), null);
  assert.ok(Date.now() - started < 200);
});

test("discoverEndpoint enforces the discovery timeout", async () => {
  const client = new BrowserCdpClient({
    localAppData: "",
    ports: [9222],
    discoveryTimeoutMs: 40,
    readFile: async () => {
      throw new Error("ENOENT");
    },
    fetch: () => new Promise(() => {}),
    WebSocket: class {},
  });
  const started = Date.now();
  assert.equal(await client.discoverEndpoint(), null);
  assert.ok(Date.now() - started >= 30);
});

test("non-loopback endpoints are rejected without opening a socket", async () => {
  let constructed = false;
  class FailWebSocket extends EventEmitter {
    constructor() {
      super();
      constructed = true;
    }
  }
  const client = new BrowserCdpClient({
    endpoint: "ws://192.168.1.20:9222/devtools/page/1",
    WebSocket: FailWebSocket,
    readFile: async () => {
      throw new Error("ENOENT");
    },
    fetch: async () => {
      throw new Error("no fetch");
    },
  });
  const result = await client.navigate("https://example.com");
  assert.deepEqual(result, { ok: false, error: "non_loopback_endpoint" });
  assert.equal(constructed, false);
});

test("listTabs fetches loopback /json/list and filters remote websocket urls", async () => {
  let requested = "";
  const client = new BrowserCdpClient({
    endpoint: "ws://127.0.0.1:9222/devtools/page/1",
    WebSocket: class {},
    readFile: async () => {
      throw new Error("ENOENT");
    },
    fetch: async (url) => {
      requested = url;
      return {
        ok: true,
        async json() {
          return [
            {
              id: "tab-1",
              type: "page",
              title: "One",
              url: "https://one.example",
              webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/tab-1",
            },
            {
              id: "tab-2",
              type: "page",
              title: "Two",
              url: "https://two.example",
              webSocketDebuggerUrl: "ws://10.0.0.5:9222/devtools/page/tab-2",
            },
          ];
        },
      };
    },
  });
  const result = await client.listTabs();
  assert.equal(requested, "http://127.0.0.1:9222/json/list");
  assert.equal(result.ok, true);
  assert.equal(result.tabs.length, 2);
  assert.equal(
    result.tabs[0].webSocketDebuggerUrl,
    "ws://127.0.0.1:9222/devtools/page/tab-1",
  );
  assert.equal(result.tabs[1].webSocketDebuggerUrl, undefined);
});

test("navigate calls Page.navigate on the page target", async () => {
  const sent = [];
  const { client } = createClient((message, ws, reply) => {
    sent.push(message);
    if (message.method === "Page.navigate") {
      return reply({ frameId: "frame-42" });
    }
    return reply({});
  });
  const result = await client.navigate("https://example.com/path?q=1");
  assert.deepEqual(result, {
    ok: true,
    url: "https://example.com/path?q=1",
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, "Page.navigate");
  assert.equal(sent[0].params.url, "https://example.com/path?q=1");
});

test("snapshotDom returns safe visible elements and skips password inputs", async () => {
  let expression = "";
  const { client } = createClient((message, ws, reply) => {
    if (message.method === "Runtime.evaluate") {
      expression = message.params.expression;
      return reply({
        result: {
          type: "object",
          value: {
            url: "https://example.com",
            title: "Example",
            elements: [
              { id: "1", tag: "button", text: "搜索" },
              { id: "2", tag: "input", text: "搜索框", type: "text" },
              { id: "3", tag: "button", text: "更多" },
            ],
          },
        },
      });
    }
    return reply({});
  });
  const result = await client.snapshotDom(2);
  assert.equal(result.ok, true);
  assert.equal(result.url, "https://example.com");
  assert.equal(result.title, "Example");
  assert.equal(result.elements.length, 2);
  assert.equal(result.elements[0].text, "搜索");
  assert.match(expression, /rawType === "password"/);
  assert.match(expression, /getBoundingClientRect/);
  assert.match(expression, /innerWidth/);
  assert.doesNotMatch(expression, /\.value\b/);
  assert.match(expression, /__proskydiveSnapshotCollect/);
});

test("clickDom re-reads geometry and dispatches trusted mouse events", async () => {
  const events = [];
  let resolveExpression = "";
  const { client } = createClient((message, ws, reply) => {
    if (message.method === "Runtime.evaluate") {
      resolveExpression = message.params.expression;
      return reply({
        result: { type: "object", value: { ok: true, x: 120, y: 80 } },
      });
    }
    if (message.method === "Input.dispatchMouseEvent") {
      events.push({ ...message.params, at: Date.now() });
      return reply({});
    }
    return reply({});
  });
  const result = await client.clickDom("1");
  assert.deepEqual(result, {
    ok: true,
    elementId: "1",
    x: 120,
    y: 80,
  });
  assert.deepEqual(
    events.map((event) => event.type),
    ["mouseMoved", "mousePressed", "mouseReleased"],
  );
  assert.equal(events[0].button, "none");
  assert.equal(events[1].button, "left");
  assert.equal(events[1].buttons, 1);
  assert.equal(events[2].button, "left");
  assert.equal(events[2].buttons, 0);
  assert.equal(events[1].x, 120);
  assert.equal(events[1].y, 80);
  assert.ok(events[2].at - events[1].at >= 12);
  assert.match(resolveExpression, /getBoundingClientRect/);
  assert.doesNotMatch(resolveExpression, /\.value\b/);
});

test("clickDom returns stale_dom_target without clicking", async () => {
  const events = [];
  const { client } = createClient((message, ws, reply) => {
    if (message.method === "Runtime.evaluate") {
      return reply({
        result: {
          type: "object",
          value: { ok: false, error: "stale_dom_target" },
        },
      });
    }
    events.push(message.method);
    return reply({});
  });
  assert.deepEqual(await client.clickDom("9"), {
    ok: false,
    error: "stale_dom_target",
  });
  assert.deepEqual(events, []);
});

test("typeDom focuses via click, uses Input.insertText and optional Enter", async () => {
  const methods = [];
  let resolveExpression = "";
  const { client } = createClient((message, ws, reply) => {
    if (message.method === "Runtime.evaluate") {
      resolveExpression = message.params.expression;
      return reply({
        result: { type: "object", value: { ok: true, x: 30, y: 40 } },
      });
    }
    methods.push({ method: message.method, params: message.params });
    return reply({});
  });
  const result = await client.typeDom("2", "你好 world", true);
  assert.deepEqual(result, {
    ok: true,
    elementId: "2",
    submitted: true,
  });
  assert.match(resolveExpression, /el\.focus\(\)/);
  const names = methods.map((entry) => entry.method);
  assert.deepEqual(names, [
    "Input.dispatchMouseEvent",
    "Input.dispatchMouseEvent",
    "Input.dispatchMouseEvent",
    "Input.insertText",
    "Input.dispatchKeyEvent",
    "Input.dispatchKeyEvent",
  ]);
  const insert = methods.find((entry) => entry.method === "Input.insertText");
  assert.equal(insert.params.text, "你好 world");
  const keys = methods.filter(
    (entry) => entry.method === "Input.dispatchKeyEvent",
  );
  assert.equal(keys[0].params.type, "keyDown");
  assert.equal(keys[0].params.key, "Enter");
  assert.equal(keys[0].params.windowsVirtualKeyCode, 13);
  assert.equal(keys[1].params.type, "keyUp");
  assert.equal(keys[1].params.key, "Enter");
});

test("typeDom without submit does not dispatch Enter", async () => {
  const methods = [];
  const { client } = createClient((message, ws, reply) => {
    if (message.method === "Runtime.evaluate") {
      return reply({
        result: { type: "object", value: { ok: true, x: 5, y: 6 } },
      });
    }
    methods.push(message.method);
    return reply({});
  });
  const result = await client.typeDom("2", "abc", false);
  assert.equal(result.ok, true);
  assert.equal(result.submitted, false);
  assert.equal(methods.includes("Input.dispatchKeyEvent"), false);
  assert.equal(methods.includes("Input.insertText"), true);
});

test("typeDom returns stale_dom_target without inserting text", async () => {
  const methods = [];
  const { client } = createClient((message, ws, reply) => {
    if (message.method === "Runtime.evaluate") {
      return reply({
        result: {
          type: "object",
          value: { ok: false, error: "stale_dom_target" },
        },
      });
    }
    methods.push(message.method);
    return reply({});
  });
  assert.deepEqual(await client.typeDom("8", "abc", true), {
    ok: false,
    error: "stale_dom_target",
  });
  assert.deepEqual(methods, []);
});

test("formatDomElements formats compact labels and truncates to maxChars", () => {
  const snapshot = {
    elements: [
      { id: "1", tag: "button", text: "搜索" },
      { id: "2", tag: "input", placeholder: "邮箱" },
    ],
  };
  assert.equal(
    formatDomElements(snapshot),
    '[#1] button "搜索"\n[#2] input "邮箱"',
  );
  assert.equal(
    cdp.formatDomElements(snapshot),
    '[#1] button "搜索"\n[#2] input "邮箱"',
  );
  const truncated = formatDomElements(snapshot, 10);
  assert.equal(truncated.length, 10);
  assert.equal(formatDomElements(snapshot, 0), "");
});

test("default singleton exposes the full public API", () => {
  for (const name of [
    "discoverEndpoint",
    "listTabs",
    "navigate",
    "snapshotDom",
    "clickDom",
    "typeDom",
    "formatDomElements",
    "close",
  ]) {
    assert.equal(typeof cdp[name], "function");
  }
});
