const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { setImmediate: flush } = require("node:timers/promises");
const BailianRealtime = require("../app/bailian-realtime");
const Live = require("../app/realtime");
const { Gemini } = require("../app/gemini");
const { defaults } = require("../app/providers");
const { screenChanged, screenSignature } = require("../app/screen-signature");

const jpeg = "data:image/jpeg;base64,Ymx1ZQ==";

class BailianSocket extends EventEmitter {
  constructor(url, options) {
    super();
    this.url = url;
    this.options = options;
    this.readyState = 0;
    this.bufferedAmount = 0;
    this.sent = [];
    this.itemSeq = 0;
  }
  open() {
    this.readyState = 1;
    this.emit("open");
  }
  send(text) {
    const message = JSON.parse(text);
    this.sent.push(message);
    if (message.type === "session.update") {
      queueMicrotask(() =>
        this.server({ type: "session.updated", session: {} }),
      );
    }
    if (message.type === "input_audio_buffer.commit") {
      queueMicrotask(() =>
        this.server({
          type: "input_audio_buffer.committed",
          item_id: "item_" + ++this.itemSeq,
        }),
      );
    }
  }
  ping() {}
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit("close");
  }
  server(event) {
    this.emit("message", JSON.stringify(event));
  }
  types(type) {
    return this.sent.filter((message) => message.type === type);
  }
}

function bailian(callbacks = {}) {
  let ws;
  class Socket extends BailianSocket {
    constructor(...args) {
      super(...args);
      ws = this;
    }
  }
  const client = new BailianRealtime(
    "sk-bailian-test-secret",
    callbacks,
    Socket,
  );
  return {
    client,
    get ws() {
      return ws;
    },
  };
}

test("Bailian finishes a single desktop action silently and ignores duplicate call ids", async () => {
  const actions = [];
  const done = [];
  const audio = [];
  const text = [];
  const { client, ws } = bailian({
    frame: async () => jpeg,
    act: async (steps) => {
      actions.push(steps);
      return "Clicked";
    },
    done: (message) => done.push(message),
    onAudio: (bytes) => audio.push(bytes),
    onText: (delta) => text.push(delta),
    status: () => {},
    cancel: () => {},
  });
  ws.open();
  ws.server({ type: "session.updated", session: {} });
  await client.voiceReady();
  await client.ask("点击发送");
  const requests = ws.types("response.create").length;
  ws.server({ type: "response.created", response: { id: "resp_silent_1" } });
  ws.server({
    type: "response.audio_transcript.delta",
    response_id: "resp_silent_1",
    delta: "好的",
  });
  ws.server({
    type: "response.audio.delta",
    response_id: "resp_silent_1",
    delta: Buffer.from([1, 2]).toString("base64"),
  });
  ws.server({
    type: "response.function_call_arguments.done",
    response_id: "resp_silent_1",
    call_id: "call_1",
    name: "desktop",
    arguments: JSON.stringify({ action: "click", x: 100, y: 200 }),
  });
  ws.server({
    type: "response.audio_transcript.delta",
    response_id: "resp_silent_1",
    delta: "正在点击",
  });
  ws.server({
    type: "response.audio.delta",
    response_id: "resp_silent_1",
    delta: Buffer.from([1, 2]).toString("base64"),
  });
  ws.server({
    type: "response.done",
    response: {
      id: "resp_silent_1",
      status: "completed",
      output: [
        {
          type: "function_call",
          status: "completed",
          call_id: "call_1",
          name: "desktop",
          arguments: JSON.stringify({ action: "click", x: 100, y: 200 }),
        },
        {
          type: "function_call",
          status: "completed",
          call_id: "call_1",
          name: "desktop",
          arguments: JSON.stringify({ action: "click", x: 100, y: 200 }),
        },
        {
          type: "function_call",
          status: "completed",
          name: "desktop",
          arguments: JSON.stringify({ action: "click", x: 100, y: 200 }),
        },
      ],
    },
  });
  await flush();
  await flush();
  assert.deepEqual(actions, [[{ action: "click", x: 100, y: 200 }]]);
  assert.equal(ws.types("response.create").length, requests);
  assert.deepEqual(done, ["Done"]);
  assert.deepEqual(audio, []);
  assert.deepEqual(text, []);
  assert.equal(
    ws
      .types("conversation.item.create")
      .filter((message) => message.item.type === "function_call_output").length,
    1,
  );
  assert.equal(client.closed, false);
  client.close();
});

test("Bailian keeps the socket alive when desktop action reports a takeover", async () => {
  const done = [];
  const errors = [];
  const { client, ws } = bailian({
    act: async () => {
      throw Object.assign(Error("Paused · You took control"), {
        takeover: true,
      });
    },
    done: (message) => done.push(message),
    error: (message) => errors.push(message),
    status: () => {},
    cancel: () => {},
  });
  ws.open();
  ws.server({ type: "session.updated", session: {} });
  await client.voiceReady();
  await client.ask("点击发送");
  const requests = ws.types("response.create").length;
  ws.server({ type: "response.created", response: { id: "resp_tk_desktop" } });
  ws.server({
    type: "response.done",
    response: {
      id: "resp_tk_desktop",
      status: "completed",
      output: [
        {
          type: "function_call",
          status: "completed",
          call_id: "call_tk_desktop",
          name: "desktop",
          arguments: JSON.stringify({ action: "click", x: 100, y: 200 }),
        },
      ],
    },
  });
  await flush();
  await flush();
  assert.equal(client.closed, false);
  assert.deepEqual(errors, []);
  assert.deepEqual(done, ["Done"]);
  assert.equal(ws.types("response.create").length, requests);
  assert.equal(
    ws
      .types("conversation.item.create")
      .filter((message) => message.item.type === "function_call_output").length,
    0,
  );
  client.close();
});

class LiveSocket extends EventEmitter {
  readyState = 0;
  sent = [];
  open() {
    this.readyState = 1;
    this.emit("open");
  }
  close() {
    this.readyState = 3;
  }
  send(data) {
    this.sent.push(JSON.parse(data));
  }
}

test("OpenAI Realtime ignores duplicate call ids and finishes a single action silently", async () => {
  const actions = [];
  const done = [];
  const timings = [];
  const client = new Live(
    "fake",
    {
      preferences: "",
      status() {},
      done: (message, options) => done.push({ message, options }),
      error: assert.fail,
      cancel() {},
      frame: async () => jpeg,
      act: async (steps) => {
        actions.push(steps);
        return "Executed";
      },
      timing: (name, data) => timings.push({ name, data }),
    },
    LiveSocket,
  );
  const ws = client.ws;
  ws.open();
  await client.ask("open calendar");
  const requests = ws.sent.filter((event) => event.type === "response.create");
  const turn = String(client.generation);
  await client.receive({
    type: "response.created",
    response: { id: "r1", metadata: { turn } },
  });
  const call = {
    type: "function_call",
    name: "desktop",
    status: "completed",
    call_id: "call_open",
    arguments: JSON.stringify({
      steps: [{ action: "open", text: "calendar" }],
    }),
  };
  await client.receive({
    type: "response.done",
    response: {
      metadata: { turn },
      status: "completed",
      output: [
        call,
        { ...call },
        {
          type: "function_call",
          name: "desktop",
          status: "completed",
          arguments: call.arguments,
        },
      ],
    },
  });
  assert.deepEqual(actions, [[{ action: "open", text: "calendar" }]]);
  assert.equal(
    ws.sent.filter((event) => event.type === "response.create").length,
    requests.length,
  );
  assert.deepEqual(done, [{ message: "Done", options: { silent: true } }]);
  assert.equal(client.seen.has("call_open"), true);
  assert.ok(timings.some((entry) => entry.name === "tool:start"));
  assert.ok(timings.some((entry) => entry.name === "tool:silent"));

  const idle = new Live(
    "fake",
    {
      preferences: "",
      status() {},
      done() {},
      error: assert.fail,
      cancel() {},
      frame: async () => jpeg,
      act: async () => "Executed",
    },
    LiveSocket,
  );
  idle.pending = true;
  idle.interrupt();
  assert.equal(idle.pending, false);
  assert.deepEqual(idle.ws.sent, []);
  idle.close();
  client.close();
});

class GeminiSocket extends EventEmitter {
  readyState = 0;
  sent = [];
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
  close() {
    this.readyState = 3;
    this.emit("close", 1000);
  }
}

test("Gemini action turn suppresses intermediate narration and emits SILENT tool responses", async (t) => {
  const actions = [];
  const done = [];
  const statuses = [];
  const audio = [];
  const previews = [];
  const errors = [];
  const bot = new Gemini(
    "google-test",
    {
      provider: "gemini",
      model: defaults.gemini,
      preferences: "",
      frame: async () => jpeg,
      arm() {},
      cancel() {},
      status: (text) => statuses.push(text),
      done: (text) => done.push(text),
      error: (text) => errors.push(text),
      preview: (text) => previews.push(text),
      onAudio: (bytes) => audio.push(bytes),
      act: async (steps) => {
        actions.push(steps);
        return "Executed";
      },
    },
    GeminiSocket,
  );
  t.after(() => bot.close());
  const ready = bot.voiceReady();
  const ws = bot.ws;
  ws.open();
  ws.message({ setupComplete: {} });
  await ready;
  await bot.ask("打开记事本");
  ws.message({
    serverContent: {
      outputTranscription: { text: "好的，我来打开。" },
      modelTurn: {
        parts: [
          {
            inlineData: {
              mimeType: "audio/pcm;rate=24000",
              data: Buffer.from([1, 2]).toString("base64"),
            },
          },
        ],
      },
    },
  });
  await flush();
  assert.deepEqual(audio, []);
  assert.ok(!statuses.includes("好的，我来打开。"));
  ws.message({
    toolCall: {
      functionCalls: [
        {
          id: "call_open",
          name: "desktop",
          args: { steps: [{ action: "open", text: "notepad" }] },
        },
      ],
    },
  });
  await flush();
  await flush();
  assert.deepEqual(actions, [[{ action: "open", text: "notepad" }]]);
  const response = ws.sent.find((event) => event.toolResponse);
  assert.ok(response);
  assert.equal(response.toolResponse.functionResponses[0].scheduling, "SILENT");
  assert.deepEqual(done, ["Done"]);
  assert.deepEqual(audio, []);
  assert.deepEqual(previews, []);
  assert.deepEqual(errors, []);
  assert.equal(bot.turn, null);
});

test("screen signatures detect unchanged and changed foreground/elements snapshots", () => {
  const base = {
    foreground: { process: "notepad.exe", title: "notes.txt", hwnd: 7 },
    windows: [{ process: "notepad.exe", title: "notes.txt" }],
    elementsText: "#1 发送\n#2 输入框",
  };
  assert.match(screenSignature(base), /^[0-9a-f]{8}$/);
  assert.equal(
    screenChanged(base, {
      foreground: { process: "notepad.exe", title: "notes.txt", hwnd: 7 },
      windows: [{ process: "notepad.exe", title: "notes.txt" }],
      elementsText: "#1  发送\n#2 输入框",
    }),
    false,
  );
  assert.equal(
    screenChanged(base, {
      ...base,
      foreground: { ...base.foreground, title: "other.txt" },
    }),
    true,
  );
  assert.equal(
    screenChanged(base, { ...base, elementsText: "#1 发送\n#2 已输入" }),
    true,
  );
  assert.equal(
    screenChanged(base, {
      ...base,
      windows: [{ process: "chrome.exe", title: "New tab" }],
    }),
    true,
  );
});
