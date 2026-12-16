const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { setImmediate: flush } = require("node:timers/promises");
const { Gemini } = require("../app/gemini");
const Live = require("../app/realtime");
const { defaults } = require("../app/providers");

const image = "data:image/jpeg;base64,";
const blue = image + "Ymx1ZQ==";
const red = image + "cmVk";
const green = image + "Z3JlZW4=";
const label = [{ action: "label", x: 500, y: 500, text: "Red" }];

class Socket extends EventEmitter {
  readyState = 0;
  sent = [];
  constructor(url, options) {
    super();
    this.url = url;
    this.headers = options?.headers;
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
  close() {
    this.readyState = 3;
    this.emit("close", 1000);
  }
}

function gemini(t, options = {}) {
  const errors = [];
  const bot = new Gemini(
    "google-test",
    {
      provider: "gemini",
      model: defaults.gemini,
      preferences: "test preferences",
      frame: async () => blue,
      arm() {},
      cancel() {},
      status() {},
      done() {},
      error: (text) => errors.push(text),
      act: async () => "Executed",
      ...options,
    },
    Socket,
  );
  t.after(() => bot.close());
  return { bot, errors };
}

async function startGemini(bot) {
  const ready = bot.voiceReady();
  const ws = bot.ws;
  ws.open();
  ws.message({ setupComplete: {} });
  await ready;
  return ws;
}

const textOf = (event) =>
  event.clientContent.turns[0].parts.find((part) => part.text)?.text;

test("Gemini ask captures the screen while observe is still pending", async (t) => {
  let release;
  let observeCalls = 0;
  const { bot } = gemini(t, {
    observe: () => {
      observeCalls++;
      return new Promise((resolve) => (release = resolve));
    },
  });
  const ws = await startGemini(bot);
  let frames = 0;
  bot.screen.frame = async () => {
    frames++;
    return blue;
  };
  const asking = bot.ask("点击发送");
  await flush();
  assert.equal(observeCalls, 1);
  assert.equal(frames, 1, "screen capture should start before observe settles");
  assert.equal(ws.sent.length, 1, "request waits for observation");
  release("Foreground: notepad");
  await asking;
  const content = ws.sent.at(-1).clientContent;
  assert.deepEqual(content.turns[0].parts[0], {
    inlineData: { mimeType: "image/jpeg", data: "Ymx1ZQ==" },
  });
  assert.equal(
    textOf(ws.sent.at(-1)),
    "点击发送\n\n[Current desktop context]\nForeground: notepad",
  );
});

test("Gemini ask proceeds without context when observe is slower than 400ms", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let release;
  const { bot, errors } = gemini(t, {
    observe: () => new Promise((resolve) => (release = resolve)),
  });
  const ready = bot.voiceReady();
  const ws = bot.ws;
  ws.open();
  ws.message({ setupComplete: {} });
  await ready;
  let settled = false;
  const asking = bot.ask("What color?").then(() => (settled = true));
  for (let i = 0; i < 10; i++) await flush();
  assert.equal(settled, false);
  t.mock.timers.tick(400);
  for (let i = 0; i < 10; i++) await flush();
  await asking;
  assert.equal(textOf(ws.sent.at(-1)), "What color?");
  release("Late context");
  await flush();
  assert.equal(textOf(ws.sent.at(-1)), "What color?");
  assert.deepEqual(errors, []);
});

test("Gemini ask ignores observe failures and synchronous throws", async (t) => {
  const { bot, errors } = gemini(t, {
    observe: () => {
      throw Error("sync failure");
    },
  });
  const ws = await startGemini(bot);
  await bot.ask("What color?");
  assert.equal(textOf(ws.sent.at(-1)), "What color?");
  assert.deepEqual(errors, []);
});

test("Gemini video frames are skipped when only the encoding changes", async (t) => {
  let view = blue;
  const { bot } = gemini(t, { frame: async () => view });
  const ws = await startGemini(bot);
  const videos = () => ws.sent.filter((event) => event.realtimeInput?.video);
  bot.audio(Buffer.alloc(bot.rate / 25));
  await flush();
  await bot.screen.reading;
  assert.equal(videos().length, 1);
  const before = bot.screen.lastSent;
  // A different base64 string for the same pixels must not be re-sent.
  bot.screen.previous = null;
  await bot.screen.update();
  await bot.screen.reading;
  assert.equal(videos().length, 1);
  assert.equal(bot.screen.lastSent, before);
  view = red;
  bot.screen.previous = null;
  await bot.screen.update();
  await bot.screen.reading;
  assert.equal(videos().length, 2);
  assert.equal(videos()[1].realtimeInput.video.data, "cmVk");
});

test("Gemini tool follow-up still sends an inline frame when the screen changed", async (t) => {
  let view = blue;
  let release;
  const actions = [];
  const { bot } = gemini(t, {
    frame: async () => view,
    act: (steps) => {
      actions.push(steps);
      return new Promise((resolve) => (release = resolve));
    },
  });
  const ws = await startGemini(bot);
  await bot.ask("Label the screen");
  assert.equal(
    ws.sent.at(-1).clientContent.turns[0].parts[0].inlineData.data,
    "Ymx1ZQ==",
  );
  ws.message({
    toolCall: {
      functionCalls: [{ id: "one", name: "desktop", args: { steps: label } }],
    },
  });
  await flush();
  assert.deepEqual(actions, [label]);
  view = red;
  release("Executed");
  await flush();
  await flush();
  const response = ws.sent.find((event) => event.toolResponse);
  assert.equal(response.toolResponse.functionResponses[0].id, "one");
  assert.equal(
    response.toolResponse.functionResponses[0].parts[0].inlineData.data,
    "cmVk",
  );
});

test("Gemini tool follow-up still pairs an identical frame after an action", async (t) => {
  let release;
  let frames = 0;
  const { bot } = gemini(t, {
    frame: async () => {
      frames++;
      return blue;
    },
    act: () => new Promise((resolve) => (release = resolve)),
  });
  const ws = await startGemini(bot);
  await bot.ask("Label the screen");
  ws.message({
    toolCall: {
      functionCalls: [{ id: "one", name: "desktop", args: { steps: label } }],
    },
  });
  await flush();
  frames = 0;
  release("Executed");
  for (let i = 0; i < 6; i++) await flush();
  const response = ws.sent.find((event) => event.toolResponse);
  assert.ok(response);
  assert.equal(frames, 1);
  assert.equal(
    response.toolResponse.functionResponses[0].parts[0].inlineData.data,
    "Ymx1ZQ==",
  );
  assert.equal(
    response.toolResponse.functionResponses[0].response.output,
    "Executed",
  );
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

test("Realtime ask starts observe in parallel with the screen capture and reports timing", async (t) => {
  let releaseObserve;
  let observeCalls = 0;
  const timings = [];
  const client = new Live(
    "fake",
    {
      preferences: "",
      status() {},
      done() {},
      error: assert.fail,
      cancel() {},
      observe: () => {
        observeCalls++;
        return new Promise((resolve) => (releaseObserve = resolve));
      },
      frame: async () => blue,
      act: async () => {},
      timing: (entry) => timings.push(entry),
    },
    LiveSocket,
  );
  t.after(() => client.close());
  const ws = client.ws;
  ws.open();
  const asking = client.ask("What is this?");
  for (let i = 0; i < 4; i++) await flush();
  assert.equal(observeCalls, 1);
  assert.equal(ws.sent.at(-1).type, "session.update");
  assert.equal(
    ws.sent.filter((event) => event.type === "response.create").length,
    0,
    "response waits for observation",
  );
  releaseObserve("Foreground: chrome");
  await asking;
  const item = ws.sent.find(
    (event) => event.type === "conversation.item.create",
  );
  assert.ok(item);
  assert.equal(ws.sent.at(-1).type, "response.create");
  assert.deepEqual(item.item.content, [
    { type: "input_image", image_url: blue },
    { type: "input_text", text: "Foreground: chrome" },
    { type: "input_text", text: "What is this?" },
  ]);
  const stages = timings.map((entry) => entry.stage);
  for (const stage of ["frame", "observe", "send", "turn"])
    assert.ok(stages.includes(stage), "missing timing stage " + stage);
  for (const entry of timings) {
    assert.equal(typeof entry.ms, "number");
    assert.ok(entry.ms >= 0);
  }
});

test("Realtime voice commit attaches observe context started during speech", async (t) => {
  let releaseObserve;
  let observeCalls = 0;
  const client = new Live(
    "fake",
    {
      preferences: "",
      status() {},
      done() {},
      error: assert.fail,
      cancel() {},
      observe: () => {
        observeCalls++;
        return new Promise((resolve) => (releaseObserve = resolve));
      },
      frame: async () => red,
      act: async () => {},
    },
    LiveSocket,
  );
  t.after(() => client.close());
  const ws = client.ws;
  ws.open();
  await client.receive({ type: "input_audio_buffer.speech_started" });
  assert.equal(observeCalls, 1);
  assert.ok(client.observation, "observation starts with speech");
  const committing = client.receive({ type: "input_audio_buffer.committed" });
  await flush();
  assert.equal(
    ws.sent.filter((event) => event.type === "response.create").length,
    0,
  );
  releaseObserve("Foreground: notepad");
  await committing;
  assert.equal(
    ws.sent.filter((event) => event.type === "response.create").length,
    1,
  );
  const hint = ws.sent.find(
    (event) =>
      event.type === "conversation.item.create" &&
      event.item.content[0].type === "input_text",
  );
  assert.equal(hint.item.content[0].text, "Foreground: notepad");
});

test("Realtime works without an observe callback or timing callback", async (t) => {
  const client = new Live(
    "fake",
    {
      preferences: "",
      status() {},
      done() {},
      error: assert.fail,
      cancel() {},
      frame: async () => blue,
      act: async () => {},
    },
    LiveSocket,
  );
  t.after(() => client.close());
  client.ws.open();
  await client.ask("hello");
  const item = client.ws.sent.find(
    (event) => event.type === "conversation.item.create",
  );
  assert.deepEqual(item.item.content, [
    { type: "input_image", image_url: blue },
    { type: "input_text", text: "hello" },
  ]);
});
