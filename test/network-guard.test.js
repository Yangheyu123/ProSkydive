const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const { EventEmitter } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const {
  redactKey,
  classifyFailure,
  collectCandidates,
  NetworkGuard,
  REGION_MESSAGE,
} = require("../app/network-guard");
const { parseProxySpec, HttpConnectAgent } = require("../app/proxy-agent");
const { Gemini } = require("../app/gemini");
const { defaults } = require("../app/providers");

test("redactKey hides Google, bearer and query keys", () => {
  const raw =
    "https://generativelanguage.googleapis.com/ws?key=AIzaSySecretKey123456789 Bearer abc.def";
  const clean = redactKey(raw);
  assert(!clean.includes("AIzaSySecretKey123456789"));
  assert(!clean.includes("abc.def"));
  assert.match(clean, /key=\*\*\*/);
});

test("classifyFailure distinguishes region, auth, quota, service and transient errors", () => {
  const region = classifyFailure(
    400,
    JSON.stringify({
      error: { message: "User location is not supported for the API use." },
    }),
  );
  assert.equal(region.kind, "region");
  assert.equal(region.retryable, true);
  assert.equal(region.message, REGION_MESSAGE);
  assert.equal(classifyFailure(403, "").kind, "auth");
  assert.equal(classifyFailure(429, "").kind, "quota");
  assert.equal(classifyFailure(503, "").kind, "service");
  assert.equal(classifyFailure(1006, "").kind, "transient");
  assert.equal(
    classifyFailure(null, "", Object.assign(Error("x"), { code: "ECONNRESET" }))
      .kind,
    "transient",
  );
  const other = classifyFailure(400, "bad request key=secret", null);
  assert.equal(other.kind, "api");
  assert.equal(other.retryable, false);
  assert.match(other.message, /HTTP 400/);
  assert(!other.message.includes("secret"));
});

test("parseProxySpec handles PAC lists, registry strings and ignores SOCKS", () => {
  assert.deepEqual(parseProxySpec("PROXY 127.0.0.1:7897; DIRECT"), {
    host: "127.0.0.1",
    port: 7897,
    auth: "",
  });
  assert.deepEqual(parseProxySpec("http=127.0.0.1:7890;https=127.0.0.1:7891"), {
    host: "127.0.0.1",
    port: 7890,
    auth: "",
  });
  assert.equal(parseProxySpec("SOCKS5 127.0.0.1:1080"), null);
  assert.equal(parseProxySpec("DIRECT"), null);
  assert.equal(parseProxySpec(""), null);
  assert.equal(
    parseProxySpec("http://user:pass@127.0.0.1:7890").auth,
    "Basic " + Buffer.from("user:pass").toString("base64"),
  );
});

test("collectCandidates prefers Electron system proxy, then registry, env, local ports and direct", async () => {
  const candidates = await collectCandidates({
    targetUrl: "wss://generativelanguage.googleapis.com/ws",
    resolveProxy: async () => "PROXY 127.0.0.1:7897; DIRECT",
    platform: "win32",
    execFile: (_, __, ___, cb) =>
      cb(
        null,
        "    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    127.0.0.1:7891\r\n",
      ),
    env: { HTTPS_PROXY: "http://127.0.0.1:7892" },
    probeLocalPorts: true,
    localPorts: [7897, 10809],
    connectCheck: async (candidate) => ({
      ok: candidate.port === 10809,
      latencyMs: 2,
    }),
  });
  assert.deepEqual(
    candidates.map((c) => [c.id, c.source]),
    [
      ["127.0.0.1:7897", "electron"],
      ["127.0.0.1:7891", "registry"],
      ["127.0.0.1:7892", "env"],
      ["127.0.0.1:10809", "local"],
      ["direct", "direct"],
    ],
  );
  const noProxy = await collectCandidates({
    targetUrl: "wss://generativelanguage.googleapis.com/ws",
    resolveProxy: async () => "DIRECT",
    platform: "linux",
    env: {
      HTTPS_PROXY: "http://127.0.0.1:7897",
      NO_PROXY: "generativelanguage.googleapis.com",
    },
  });
  assert.deepEqual(
    noProxy.map((c) => c.id),
    ["direct"],
  );
});

test("NetworkGuard blacklists failed channels and remembers the last good channel", async () => {
  let now = 1000;
  const guard = new NetworkGuard({
    now: () => now,
    regionBlockMs: 60000,
    transientBlockMs: 5000,
    lastGoodTtl: 20000,
  });
  const options = {
    resolveProxy: async () => "PROXY 127.0.0.1:7897; DIRECT",
    platform: "linux",
    env: { HTTPS_PROXY: "http://127.0.0.1:7898" },
  };
  let picked = await guard.pickCandidates(
    "wss://generativelanguage.googleapis.com/ws",
    options,
  );
  assert.deepEqual(
    picked.map((c) => c.id),
    ["127.0.0.1:7897", "127.0.0.1:7898", "direct"],
  );
  guard.markSuccess(picked[1]);
  picked = await guard.pickCandidates(
    "wss://generativelanguage.googleapis.com/ws",
    options,
  );
  assert.equal(picked[0].id, "127.0.0.1:7898");
  guard.markFailure({ id: "127.0.0.1:7897" }, "region");
  picked = await guard.pickCandidates(
    "wss://generativelanguage.googleapis.com/ws",
    options,
  );
  assert.deepEqual(
    picked.map((c) => c.id),
    ["127.0.0.1:7898", "direct"],
  );
  now += 60000;
  picked = await guard.pickCandidates(
    "wss://generativelanguage.googleapis.com/ws",
    options,
  );
  assert.deepEqual(
    picked.map((c) => c.id),
    ["127.0.0.1:7897", "127.0.0.1:7898", "direct"],
  );
  guard.markSuccess(picked[1]);
  now += 15000;
  picked = await guard.pickCandidates(
    "wss://generativelanguage.googleapis.com/ws",
    options,
  );
  assert.equal(picked[0].id, "127.0.0.1:7898");
  now += 10000;
  picked = await guard.pickCandidates(
    "wss://generativelanguage.googleapis.com/ws",
    options,
  );
  assert.equal(picked[0].id, "127.0.0.1:7897");
  guard.reset();
  picked = await guard.pickCandidates(
    "wss://generativelanguage.googleapis.com/ws",
    options,
  );
  assert.equal(picked[0].id, "127.0.0.1:7897");
});

test("diagnose reports region advice, usable channels and missing channels", async () => {
  const guard = new NetworkGuard();
  const region = await guard.diagnose({
    targetUrl: "wss://generativelanguage.googleapis.com/ws",
    resolveProxy: async () => "PROXY 127.0.0.1:7897; DIRECT",
    platform: "linux",
    env: {},
    apiKey: "google-test",
    direct: true,
    httpCheck: async (_url, opts) => {
      if (opts.agent) {
        return {
          statusCode: 400,
          body: "User location is not supported for the API use.",
        };
      }
      return { statusCode: 200, body: "{}" };
    },
  });
  assert.equal(region.ok, true);
  assert.match(region.advice, /User location is not supported/);
  assert.equal(
    region.candidates.find((c) => c.type === "proxy").kind,
    "region",
  );

  const none = await guard.diagnose({
    targetUrl: "wss://generativelanguage.googleapis.com/ws",
    resolveProxy: async () => "PROXY 127.0.0.1:7897",
    platform: "linux",
    env: {},
    connectCheck: async () => ({ ok: false, error: "ECONNREFUSED" }),
  });
  assert.equal(none.ok, false);
  assert.match(none.advice, /未检测到可用网络通道/);

  const healthy = await guard.diagnose({
    targetUrl: "wss://generativelanguage.googleapis.com/ws",
    resolveProxy: async () => "PROXY 127.0.0.1:7897",
    platform: "linux",
    env: {},
    connectCheck: async () => ({ ok: true, latencyMs: 4 }),
  });
  assert.equal(healthy.ok, true);
  assert.match(healthy.advice, /可用通道/);
});

test("HttpConnectAgent gives up on a stalled proxy CONNECT", async (t) => {
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  const port = server.address().port;
  const agent = new HttpConnectAgent(
    { host: "127.0.0.1", port, auth: "" },
    { connectTimeout: 120 },
  );
  const started = Date.now();
  const error = await new Promise((resolve) => {
    agent.createConnection(
      { host: "example.com", port: 443, servername: "example.com" },
      (err) => resolve(err),
    );
  });
  assert(error instanceof Error);
  assert.match(error.message, /timed out/i);
  assert(Date.now() - started < 2000);
});

class FakeRes extends EventEmitter {
  constructor(statusCode, body) {
    super();
    this.statusCode = statusCode;
    this.body = body;
  }
  resume() {}
}
class FakeSocket extends EventEmitter {
  static instances = [];
  readyState = 0;
  sent = [];
  constructor(url, options) {
    super();
    this.url = url;
    this.options = options;
    this.terminated = false;
    FakeSocket.instances.push(this);
  }
  open() {
    this.readyState = 1;
    this.emit("open");
  }
  send(json) {
    this.sent.push(JSON.parse(json));
  }
  message(event) {
    this.emit("message", Buffer.from(JSON.stringify(event)));
  }
  close(code = 1000) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit("close", code);
  }
  terminate() {
    this.terminated = true;
    this.close(1006);
  }
}
function makeGuard(sequence) {
  const picks = [];
  const failures = [];
  const successes = [];
  return {
    picks,
    failures,
    successes,
    async pickProxyAgent(_url, options) {
      const id = sequence[Math.min(picks.length, sequence.length - 1)];
      picks.push({ id, excludeIds: [...(options.excludeIds || [])] });
      return {
        agent: undefined,
        candidate: { id, type: "proxy", host: "127.0.0.1", port: 7897 },
      };
    },
    markSuccess(candidate) {
      successes.push(candidate.id);
    },
    markFailure(candidate, kind) {
      failures.push([candidate.id, kind]);
    },
  };
}
function makeGemini(guard, callbacks = {}) {
  const errors = [];
  const statuses = [];
  const bot = new Gemini(
    "google-test",
    {
      provider: "gemini",
      model: defaults.gemini,
      preferences: "",
      frame: async () => "data:image/jpeg;base64,YQ==",
      arm() {},
      cancel() {},
      status: (text) => statuses.push(text),
      done() {},
      error: (text) => errors.push(text),
      act: async () => "Executed",
      networkGuard: guard,
      ...callbacks,
    },
    FakeSocket,
  );
  return { bot, errors, statuses };
}

test("Gemini switches proxy channel when Google rejects the exit region and still connects", async (t) => {
  FakeSocket.instances = [];
  const guard = makeGuard(["jp-node", "us-node"]);
  const { bot, errors, statuses } = makeGemini(guard);
  t.after(() => bot.close());
  const ready = bot.voiceReady();
  await delay(20);
  const first = FakeSocket.instances[0];
  const res = new FakeRes(
    400,
    JSON.stringify({ error: { message: "User location is not supported" } }),
  );
  first.emit("unexpected-response", {}, res);
  res.emit("data", Buffer.from(res.body));
  res.emit("end");
  await delay(220);
  const second = FakeSocket.instances[1];
  assert(second, "second socket should be opened with the next channel");
  assert(first.terminated);
  second.open();
  second.message({ setupComplete: {} });
  await ready;
  assert.equal(bot.ready, true);
  assert.equal(bot.candidate.id, "us-node");
  assert.deepEqual(guard.failures, [["jp-node", "region"]]);
  assert.deepEqual(guard.successes, ["us-node"]);
  assert(statuses.some((text) => /切换/.test(text)));
  assert.deepEqual(errors, []);
});

test("Gemini reconnects automatically after an unexpected disconnect", async (t) => {
  FakeSocket.instances = [];
  const guard = makeGuard(["node-a", "node-b"]);
  const { bot, errors, statuses } = makeGemini(guard);
  t.after(() => bot.close());
  const ready = bot.voiceReady();
  await delay(20);
  const first = FakeSocket.instances[0];
  first.open();
  first.message({ setupComplete: {} });
  await ready;
  assert.equal(bot.candidate.id, "node-a");
  first.emit("close", 1006);
  await delay(420);
  const second = FakeSocket.instances[1];
  assert(second, "reconnect should create a new socket");
  second.open();
  second.message({ setupComplete: {} });
  await delay(30);
  assert.equal(bot.ready, true);
  assert.equal(bot.candidate.id, "node-b");
  assert.deepEqual(guard.failures, [["node-a", "transient"]]);
  assert(statuses.some((text) => /自动切换网络通道并恢复连接/.test(text)));
  assert.deepEqual(errors, []);
});

test("Gemini fails fast on invalid API key without rotating channels", async (t) => {
  FakeSocket.instances = [];
  const guard = makeGuard(["jp-node", "us-node"]);
  const { bot } = makeGemini(guard);
  t.after(() => bot.close());
  const connecting = bot.voiceReady();
  await delay(20);
  const first = FakeSocket.instances[0];
  const res = new FakeRes(401, "unauthorized");
  first.emit("unexpected-response", {}, res);
  res.emit("data", Buffer.from(res.body));
  res.emit("end");
  await assert.rejects(connecting, /密钥无效/);
  assert.equal(FakeSocket.instances.length, 1);
  assert.deepEqual(guard.failures, [["jp-node", "auth"]]);
});
