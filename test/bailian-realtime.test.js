const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("fs");
const path = require("path");
const BailianRealtime = require("../app/bailian-realtime");
const {
  realtimeEndpoint,
  redact,
  defaultModel,
} = require("../app/bailian-realtime");

const jpeg =
  "data:image/jpeg;base64," +
  fs
    .readFileSync(path.join(__dirname, "fixtures", "blue.jpg"))
    .toString("base64");

class MockSocket extends EventEmitter {
  constructor(url, options) {
    super();
    this.url = url;
    this.options = options;
    this.readyState = 0;
    this.bufferedAmount = 0;
    this.sent = [];
    this.itemSeq = 0;
    this.autoSession = true;
    this.autoCommit = true;
    this.closed = false;
  }
  open() {
    this.readyState = 1;
    this.emit("open");
  }
  send(text) {
    const message = JSON.parse(text);
    this.sent.push(message);
    if (message.type === "session.update" && this.autoSession) {
      queueMicrotask(() =>
        this.server({ type: "session.updated", session: {} }),
      );
    }
    if (message.type === "input_audio_buffer.commit" && this.autoCommit) {
      queueMicrotask(() =>
        this.server({
          type: "input_audio_buffer.committed",
          item_id: "item_" + ++this.itemSeq,
        }),
      );
    }
  }
  ping() {
    this.pings = (this.pings || 0) + 1;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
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

function setup(callbacks = {}) {
  let ws;
  class Socket extends MockSocket {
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

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("BailianRealtime connects to the realtime endpoint and registers desktop tools", async () => {
  const { client, ws } = setup({
    preferences: "Be concise.",
    region: "cn-beijing",
  });
  assert.equal(client.rate, 16000);
  assert.equal(BailianRealtime.rate, 16000);
  assert.equal(
    ws.url,
    "wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=" +
      encodeURIComponent(defaultModel),
  );
  assert.equal(
    ws.options.headers.Authorization,
    "Bearer sk-bailian-test-secret",
  );
  assert.equal(ws.options.perMessageDeflate, false);
  ws.open();
  const update = ws.types("session.update")[0];
  assert.equal(update.session.modalities.join(","), "text,audio");
  assert.equal(update.session.turn_detection.type, "semantic_vad");
  assert.equal(update.session.turn_detection.create_response, false);
  assert.equal(update.session.turn_detection.interrupt_response, true);
  assert.equal(update.session.audio.input.format.type, "pcm");
  assert.equal(update.session.audio.input.format.sample_rate, 16000);
  assert.equal(update.session.audio.output.format.sample_rate, 24000);
  assert.equal(update.session.tools.length, 1);
  assert.equal(update.session.tools[0].name, "desktop");
  assert.equal(
    update.session.tools[0].parameters.properties.action.type,
    "string",
  );
  assert.match(update.session.instructions, /Be concise\./);
  assert.equal(client.ready, false);
  ws.server({ type: "session.created", session: {} });
  ws.server({ type: "session.updated", session: {} });
  await client.voiceReady();
  assert.equal(client.ready, true);
  client.close();
  assert.equal(ws.closed, true);
});

test("BailianRealtime derives regional and workspace endpoints", () => {
  assert.equal(
    realtimeEndpoint("m", { region: "ap-southeast-1" }),
    "wss://dashscope-intl.aliyuncs.com/api-ws/v1/realtime?model=m",
  );
  assert.equal(
    realtimeEndpoint("m", { workspaceId: "ws-1", region: "cn-beijing" }),
    "wss://ws-1.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model=m",
  );
  assert.equal(
    realtimeEndpoint("m", { baseUrl: "https://dashscope.aliyuncs.com" }),
    "wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=m",
  );
  assert.throws(
    () => realtimeEndpoint("m", { endpoint: "http://example.com" }),
    /wss:\/\//,
  );
  assert.throws(
    () => realtimeEndpoint("m", { workspaceId: "bad id" }),
    /Workspace ID/,
  );
  assert.equal(redact("Bearer sk-secret", "sk-secret"), "Bearer [redacted]");
  assert.equal(redact("key=sk-secret", "sk-secret"), "key=[redacted]");
});

test("BailianRealtime streams 16 kHz PCM and drops audio before ready", async () => {
  const { client, ws } = setup();
  client.audio(Buffer.alloc(640, 1));
  assert.equal(ws.sent.length, 0);
  ws.open();
  ws.server({ type: "session.updated", session: {} });
  await client.voiceReady();
  const chunk = Buffer.alloc(640, 2);
  client.audio(chunk);
  const append = ws.types("input_audio_buffer.append")[0];
  assert.equal(append.audio, chunk.toString("base64"));
  client.close();
});

test("BailianRealtime ask uploads image plus text in manual mode and streams text and audio", async () => {
  const deltas = [];
  const audio = [];
  const statuses = [];
  const done = [];
  const actions = [];
  const { client, ws } = setup({
    frame: async () => jpeg,
    act: async (steps) => actions.push(steps),
    status: (text) => statuses.push(text),
    done: (text) => done.push(text),
    onText: (delta) => deltas.push(delta),
    onAudio: (bytes) => audio.push(bytes),
    cancel: () => {},
  });
  ws.open();
  ws.server({ type: "session.updated", session: {} });
  await client.voiceReady();
  await client.ask("What color is this?");
  const types = ws.sent.map((message) => message.type);
  assert.deepEqual(types, [
    "session.update",
    "session.update",
    "input_audio_buffer.append",
    "input_image_buffer.append",
    "conversation.item.create",
    "input_audio_buffer.commit",
    "session.update",
    "response.create",
  ]);
  const manual = ws.types("session.update")[1];
  assert.equal(manual.session.turn_detection, null);
  const restored = ws.types("session.update")[2];
  assert.equal(restored.session.turn_detection.type, "semantic_vad");
  assert.equal(
    ws.types("input_image_buffer.append")[0].image,
    jpeg.slice("data:image/jpeg;base64,".length),
  );
  const item = ws.types("conversation.item.create")[0].item;
  assert.equal(item.role, "user");
  assert.deepEqual(item.content, [
    { type: "input_text", text: "What color is this?" },
  ]);
  ws.server({ type: "response.created", response: { id: "resp_1" } });
  ws.server({
    type: "response.audio_transcript.delta",
    response_id: "resp_1",
    delta: "Blue",
  });
  const pcm = Buffer.from([1, 2, 3, 4]);
  ws.server({
    type: "response.audio.delta",
    response_id: "resp_1",
    delta: pcm.toString("base64"),
  });
  ws.server({
    type: "response.done",
    response: {
      id: "resp_1",
      status: "completed",
      output: [
        {
          type: "message",
          content: [{ type: "audio", transcript: "Blue" }],
        },
      ],
    },
  });
  assert.deepEqual(deltas, ["Blue"]);
  assert.deepEqual(
    audio.map((bytes) => bytes.toString("hex")),
    ["01020304"],
  );
  assert.ok(statuses.includes("Blue"));
  assert.deepEqual(done, ["Blue"]);
  assert.equal(actions.length, 0);
  client.close();
});

test("BailianRealtime executes multi-step desktop tool calls and returns results", async () => {
  const actions = [];
  const done = [];
  const { client, ws } = setup({
    act: async (steps) => {
      actions.push(steps);
      return steps[0].action === "click" ? "Clicked" : "Typed";
    },
    done: (text) => done.push(text),
    status: () => {},
  });
  ws.open();
  ws.server({ type: "session.updated", session: {} });
  await client.voiceReady();
  await client.ask("Click and type");
  const start = ws.sent.length;
  ws.server({
    type: "response.function_call_arguments.done",
    response_id: "resp_1",
    call_id: "call_1",
    name: "desktop",
    arguments: JSON.stringify({ action: "click", x: 100, y: 200 }),
  });
  ws.server({
    type: "response.done",
    response: {
      id: "resp_1",
      status: "completed",
      output: [
        {
          type: "function_call",
          status: "completed",
          call_id: "call_1",
          name: "desktop",
          arguments: JSON.stringify({ action: "click", x: 100, y: 200 }),
        },
      ],
    },
  });
  await tick();
  await tick();
  assert.deepEqual(actions[0], [{ action: "click", x: 100, y: 200 }]);
  const output = ws
    .types("conversation.item.create")
    .find((message) => message.item.type === "function_call_output");
  assert.equal(output.item.call_id, "call_1");
  assert.equal(output.item.output, "Clicked");
  assert.equal(ws.types("response.create").length, 2);
  assert.ok(
    ws.sent.slice(start).some((message) => message.type === "response.create"),
  );
  ws.server({ type: "response.created", response: { id: "resp_2" } });
  ws.server({
    type: "response.function_call_arguments.done",
    response_id: "resp_2",
    call_id: "call_2",
    name: "desktop",
    arguments: JSON.stringify({ action: "type", text: "hello" }),
  });
  ws.server({
    type: "response.done",
    response: {
      id: "resp_2",
      status: "completed",
      output: [
        {
          type: "function_call",
          status: "completed",
          call_id: "call_2",
          name: "desktop",
          arguments: JSON.stringify({ action: "type", text: "hello" }),
        },
      ],
    },
  });
  await tick();
  await tick();
  assert.deepEqual(actions[1], [{ action: "type", text: "hello" }]);
  assert.equal(ws.types("response.create").length, 3);
  ws.server({ type: "response.created", response: { id: "resp_3" } });
  ws.server({
    type: "response.audio_transcript.delta",
    response_id: "resp_3",
    delta: "Done",
  });
  ws.server({
    type: "response.done",
    response: { id: "resp_3", status: "completed", output: [] },
  });
  assert.deepEqual(done, ["Done"]);
  client.close();
});

test("BailianRealtime handles voice turns, barge-in cancellation, and input transcripts", async () => {
  const statuses = [];
  const transcripts = [];
  let cancels = 0;
  const done = [];
  const { client, ws } = setup({
    frame: async () => jpeg,
    act: async () => "ok",
    status: (text) => statuses.push(text),
    done: (text) => done.push(text),
    onInputTranscript: (text, final) => transcripts.push({ text, final }),
    cancel: () => cancels++,
  });
  ws.open();
  ws.server({ type: "session.updated", session: {} });
  await client.voiceReady();
  client.audio(Buffer.alloc(640, 1));
  ws.server({ type: "input_audio_buffer.speech_started" });
  await tick();
  assert.equal(ws.types("input_image_buffer.append").length, 1);
  assert.ok(statuses.includes("Listening…"));
  ws.server({
    type: "conversation.item.input_audio_transcription.delta",
    delta: "打开",
  });
  ws.server({
    type: "conversation.item.input_audio_transcription.completed",
    transcript: "打开浏览器",
  });
  ws.server({
    type: "input_audio_buffer.committed",
    item_id: "item_voice_1",
  });
  assert.equal(ws.types("response.create").length, 1);
  ws.server({ type: "response.created", response: { id: "resp_v1" } });
  assert.equal(client.pending, true);
  client.interrupt();
  assert.equal(cancels, 2);
  assert.equal(ws.types("response.cancel").length, 1);
  assert.equal(client.pending, false);
  ws.server({
    type: "response.done",
    response: {
      id: "resp_v1",
      status: "completed",
      output: [{ type: "message", content: [{ transcript: "late" }] }],
    },
  });
  assert.deepEqual(done, []);
  assert.deepEqual(transcripts, [
    { text: "打开", final: false },
    { text: "打开浏览器", final: true },
  ]);
  client.close();
});

test("BailianRealtime prunes old image history items", async () => {
  const { client, ws } = setup({
    frame: async () => jpeg,
    act: async () => "ok",
    done: () => {},
  });
  ws.open();
  ws.server({ type: "session.updated", session: {} });
  await client.voiceReady();
  await client.ask("first");
  ws.server({
    type: "response.done",
    response: { id: "r1", status: "completed", output: [] },
  });
  assert.equal(ws.types("conversation.item.delete").length, 0);
  await client.ask("second");
  ws.server({
    type: "response.done",
    response: { id: "r2", status: "completed", output: [] },
  });
  const deletes = ws.types("conversation.item.delete");
  assert.equal(deletes.length, 1);
  assert.equal(deletes[0].item_id, "item_1");
  assert.deepEqual(client.images, ["item_2"]);
  client.close();
});

test("BailianRealtime registers run_desktop_task alongside desktop when runTask is provided", () => {
  const { client, ws } = setup({
    runTask: async () => "done",
    preferences: "Be concise.",
  });
  ws.open();
  const update = ws.types("session.update")[0];
  assert.deepEqual(
    update.session.tools.map((item) => item.name),
    ["run_desktop_task", "desktop"],
  );
  const taskTool = update.session.tools[0];
  assert.equal(taskTool.type, "function");
  assert.deepEqual(taskTool.parameters.required, ["goal"]);
  assert.equal(taskTool.parameters.properties.goal.type, "string");
  assert.match(update.session.instructions, /全双工语音总控助手/);
  assert.match(update.session.instructions, /run_desktop_task/);
  assert.match(update.session.instructions, /Be concise\./);
  client.close();
});

test("BailianRealtime injects precision control rules into the system prompt", () => {
  const { client, ws } = setup({
    runTask: async () => "done",
    preferences: "Be concise.",
  });
  ws.open();
  const update = ws.types("session.update")[0];
  assert.match(update.session.instructions, /精准操控规则/);
  assert.match(update.session.instructions, /focus_window/);
  assert.match(update.session.instructions, /alt\+f4/);
  assert.match(update.session.instructions, /纯聊天/);
  assert.match(update.session.instructions, /run_desktop_task/);
  assert.match(update.session.instructions, /Be concise\./);
  client.close();
});

test("BailianRealtime treats a spoken stop command as an immediate interrupt", async () => {
  let started;
  const ready = new Promise((resolve) => (started = resolve));
  let resolveTask;
  const seen = [];
  const transcripts = [];
  let cancels = 0;
  const { client, ws } = setup({
    runTask: (goal, signal) => {
      seen.push({ goal, signal });
      started();
      return new Promise((resolve) => {
        resolveTask = resolve;
      });
    },
    status: () => {},
    cancel: () => cancels++,
    onInputTranscript: (text, final) => transcripts.push({ text, final }),
  });
  ws.open();
  ws.server({ type: "session.updated", session: {} });
  await client.voiceReady();
  await client.ask("打开记事本");
  ws.server({ type: "response.created", response: { id: "resp_stop_1" } });
  ws.server({
    type: "response.done",
    response: {
      id: "resp_stop_1",
      status: "completed",
      output: [
        {
          type: "function_call",
          status: "completed",
          call_id: "call_stop_1",
          name: "run_desktop_task",
          arguments: JSON.stringify({ goal: "打开记事本写一段话" }),
        },
      ],
    },
  });
  await ready;
  assert.equal(seen[0].signal.aborted, false);
  const cancelsBefore = cancels;
  ws.server({
    type: "conversation.item.input_audio_transcription.completed",
    transcript: "停",
  });
  assert.equal(seen[0].signal.aborted, true);
  assert.equal(cancels, cancelsBefore + 1);
  assert.deepEqual(transcripts.at(-1), { text: "停", final: true });
  resolveTask("迟到的结果");
  await tick();
  await tick();
  const outputs = ws
    .types("conversation.item.create")
    .filter((message) => message.item.type === "function_call_output");
  assert.equal(outputs.length, 0);
  client.close();
});

test("BailianRealtime delegates run_desktop_task to runTask and voices its summary", async () => {
  const seen = [];
  const done = [];
  const { client, ws } = setup({
    runTask: async (goal, signal) => {
      seen.push({ goal, signal });
      return "已在浏览器中打开新闻首页。";
    },
    done: (text) => done.push(text),
    status: () => {},
  });
  ws.open();
  ws.server({ type: "session.updated", session: {} });
  await client.voiceReady();
  await client.ask("我想看新闻");
  const requests = ws.types("response.create").length;
  ws.server({ type: "response.created", response: { id: "resp_task_1" } });
  ws.server({
    type: "response.function_call_arguments.done",
    response_id: "resp_task_1",
    call_id: "call_task",
    name: "run_desktop_task",
    arguments: JSON.stringify({ goal: "打开浏览器看今天的新闻" }),
  });
  ws.server({
    type: "response.done",
    response: {
      id: "resp_task_1",
      status: "completed",
      output: [
        {
          type: "function_call",
          status: "completed",
          call_id: "call_task",
          name: "run_desktop_task",
          arguments: JSON.stringify({ goal: "打开浏览器看今天的新闻" }),
        },
      ],
    },
  });
  await tick();
  await tick();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].goal, "打开浏览器看今天的新闻");
  assert.equal(seen[0].signal.aborted, false);
  const output = ws
    .types("conversation.item.create")
    .find((message) => message.item.type === "function_call_output");
  assert.equal(output.item.call_id, "call_task");
  assert.equal(output.item.output, "已在浏览器中打开新闻首页。");
  assert.equal(ws.types("response.create").length, requests + 1);
  ws.server({ type: "response.created", response: { id: "resp_task_2" } });
  ws.server({
    type: "response.audio_transcript.delta",
    response_id: "resp_task_2",
    delta: "已经帮你打开新闻了。",
  });
  ws.server({
    type: "response.done",
    response: { id: "resp_task_2", status: "completed", output: [] },
  });
  assert.deepEqual(done, ["已经帮你打开新闻了。"]);
  client.close();
});

test("BailianRealtime aborts an in-flight run_desktop_task on interrupt", async () => {
  let started;
  const ready = new Promise((resolve) => (started = resolve));
  let resolveTask;
  const seen = [];
  const { client, ws } = setup({
    runTask: (goal, signal) => {
      seen.push({ goal, signal });
      started();
      return new Promise((resolve) => {
        resolveTask = resolve;
      });
    },
    status: () => {},
  });
  ws.open();
  ws.server({ type: "session.updated", session: {} });
  await client.voiceReady();
  await client.ask("打开记事本");
  ws.server({ type: "response.created", response: { id: "resp_abort_1" } });
  ws.server({
    type: "response.done",
    response: {
      id: "resp_abort_1",
      status: "completed",
      output: [
        {
          type: "function_call",
          status: "completed",
          call_id: "call_abort_1",
          name: "run_desktop_task",
          arguments: JSON.stringify({ goal: "打开记事本写一段话" }),
        },
      ],
    },
  });
  await ready;
  assert.equal(seen[0].goal, "打开记事本写一段话");
  assert.equal(seen[0].signal.aborted, false);
  const requests = ws.types("response.create").length;
  const outputs = ws.types("conversation.item.create").length;
  client.interrupt();
  assert.equal(seen[0].signal.aborted, true);
  resolveTask("迟到的结果");
  await tick();
  await tick();
  assert.equal(ws.types("response.create").length, requests);
  assert.equal(ws.types("conversation.item.create").length, outputs);
  client.close();
});

test("BailianRealtime aborts an in-flight run_desktop_task on close", async () => {
  let started;
  const ready = new Promise((resolve) => (started = resolve));
  let signalSeen;
  const { client, ws } = setup({
    runTask: (goal, signal) => {
      signalSeen = signal;
      started();
      return new Promise(() => {});
    },
    status: () => {},
  });
  ws.open();
  ws.server({ type: "session.updated", session: {} });
  await client.voiceReady();
  await client.ask("关闭当前窗口");
  ws.server({
    type: "response.done",
    response: {
      id: "resp_close_1",
      status: "completed",
      output: [
        {
          type: "function_call",
          status: "completed",
          call_id: "call_close_1",
          name: "run_desktop_task",
          arguments: JSON.stringify({ goal: "关闭当前窗口" }),
        },
      ],
    },
  });
  await ready;
  assert.equal(signalSeen.aborted, false);
  client.close();
  assert.equal(signalSeen.aborted, true);
  assert.equal(client.closed, true);
});

test("BailianRealtime redacts keys from server errors and ignores benign cancel errors", async () => {
  const secret = "sk-super-secret-key-123456";
  let ws;
  class Socket extends MockSocket {
    constructor(...args) {
      super(...args);
      ws = this;
    }
  }
  const errors = [];
  const client = new BailianRealtime(
    secret,
    { error: (message) => errors.push(message) },
    Socket,
  );
  ws.open();
  ws.server({
    type: "error",
    error: { code: "response_cancel_not_active", message: "not active" },
  });
  assert.equal(client.closed, false);
  ws.server({
    type: "error",
    error: { code: "COMMON_ERROR", message: "Rejected key " + secret },
  });
  assert.equal(client.closed, true);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /\[redacted\]/);
  assert(!errors[0].includes(secret));
  await assert.rejects(
    client.voiceReady(),
    (error) =>
      !error.message.includes(secret) && /\[redacted\]/.test(error.message),
  );
});

test("BailianRealtime pings the socket every 25s and stops the heartbeat on close", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { client, ws } = setup();
  ws.open();
  ws.server({ type: "session.updated", session: {} });
  await client.voiceReady();
  t.mock.timers.tick(25000);
  assert.equal(ws.pings, 1);
  ws.ping = undefined;
  t.mock.timers.tick(25000);
  assert.equal(ws.pings, 1);
  assert.equal(client.closed, false);
  client.close();
  t.mock.timers.tick(300000);
  assert.equal(ws.pings, 1);
});

test("BailianRealtime clears audio playback state when interrupted", async () => {
  let audioDone = 0;
  const { client, ws } = setup({ onAudioDone: () => audioDone++ });
  ws.open();
  ws.server({ type: "session.updated", session: {} });
  await client.voiceReady();
  client.interrupt();
  assert.equal(audioDone, 1);
  client.close();
});

test("BailianRealtime survives non-fatal concurrency errors without killing the session", async () => {
  const errors = [];
  const { client, ws } = setup({ error: (message) => errors.push(message) });
  ws.open();
  ws.server({ type: "session.updated", session: {} });
  await client.voiceReady();
  for (const error of [
    {
      code: "conversation_already_has_active_response",
      message: "conversation already has an active response",
    },
    { message: "Another active response in progress" },
    {
      code: "response_cancel_not_active",
      message: "cancel requested but no active response",
    },
  ]) {
    client.pending = true;
    ws.server({ type: "error", error });
    assert.equal(client.closed, false, error.code || error.message);
    assert.equal(client.pending, false, error.code || error.message);
  }
  assert.deepEqual(errors, []);
  ws.server({ type: "error", error: { code: "FATAL", message: "boom" } });
  assert.equal(client.closed, true);
  assert.deepEqual(errors, ["boom"]);
  client.close();
});

test("BailianRealtime ends the round when run_desktop_task reports a takeover", async () => {
  const goals = [];
  const errors = [];
  const { client, ws } = setup({
    runTask: async (goal) => {
      goals.push(goal);
      throw Object.assign(Error("Paused · You took control"), {
        takeover: true,
      });
    },
    error: (message) => errors.push(message),
    status: () => {},
  });
  ws.open();
  ws.server({ type: "session.updated", session: {} });
  await client.voiceReady();
  await client.ask("帮我打开记事本");
  const before = ws.sent.length;
  ws.server({ type: "response.created", response: { id: "resp_tk_1" } });
  ws.server({
    type: "response.function_call_arguments.done",
    response_id: "resp_tk_1",
    call_id: "call_tk_1",
    name: "run_desktop_task",
    arguments: JSON.stringify({ goal: "打开记事本" }),
  });
  ws.server({
    type: "response.done",
    response: {
      id: "resp_tk_1",
      status: "completed",
      output: [
        {
          type: "function_call",
          status: "completed",
          call_id: "call_tk_1",
          name: "run_desktop_task",
          arguments: JSON.stringify({ goal: "打开记事本" }),
        },
      ],
    },
  });
  await tick();
  await tick();
  assert.deepEqual(goals, ["打开记事本"]);
  assert.deepEqual(errors, []);
  assert.equal(client.closed, false);
  assert.equal(ws.sent.length, before);
  assert.equal(
    ws
      .types("conversation.item.create")
      .filter((message) => message.item.type === "function_call_output").length,
    0,
  );
  client.close();
});

test("BailianRealtime ends the round when run_desktop_task reports a cancel", async () => {
  const goals = [];
  const { client, ws } = setup({
    runTask: async (goal) => {
      goals.push(goal);
      throw Error("Cancelled");
    },
    status: () => {},
  });
  ws.open();
  ws.server({ type: "session.updated", session: {} });
  await client.voiceReady();
  await client.ask("删除这个文件");
  const before = ws.sent.length;
  ws.server({ type: "response.created", response: { id: "resp_tk_2" } });
  ws.server({
    type: "response.function_call_arguments.done",
    response_id: "resp_tk_2",
    call_id: "call_tk_2",
    name: "run_desktop_task",
    arguments: JSON.stringify({ goal: "删除这个文件" }),
  });
  ws.server({
    type: "response.done",
    response: {
      id: "resp_tk_2",
      status: "completed",
      output: [
        {
          type: "function_call",
          status: "completed",
          call_id: "call_tk_2",
          name: "run_desktop_task",
          arguments: JSON.stringify({ goal: "删除这个文件" }),
        },
      ],
    },
  });
  await tick();
  await tick();
  assert.deepEqual(goals, ["删除这个文件"]);
  assert.equal(client.closed, false);
  assert.equal(ws.sent.length, before);
  client.close();
});

test("BailianRealtime still feeds recoverable runTask failures back to the model", async () => {
  const goals = [];
  const { client, ws } = setup({
    runTask: async (goal) => {
      goals.push(goal);
      throw Error("temporary failure");
    },
    status: () => {},
  });
  ws.open();
  ws.server({ type: "session.updated", session: {} });
  await client.voiceReady();
  await client.ask("帮我打开记事本");
  ws.server({ type: "response.created", response: { id: "resp_fail_1" } });
  ws.server({
    type: "response.function_call_arguments.done",
    response_id: "resp_fail_1",
    call_id: "call_fail_1",
    name: "run_desktop_task",
    arguments: JSON.stringify({ goal: "打开记事本" }),
  });
  ws.server({
    type: "response.done",
    response: {
      id: "resp_fail_1",
      status: "completed",
      output: [
        {
          type: "function_call",
          status: "completed",
          call_id: "call_fail_1",
          name: "run_desktop_task",
          arguments: JSON.stringify({ goal: "打开记事本" }),
        },
      ],
    },
  });
  await tick();
  await tick();
  const output = ws
    .types("conversation.item.create")
    .find((message) => message.item.type === "function_call_output");
  assert.equal(output.item.call_id, "call_fail_1");
  assert.equal(output.item.output, "任务执行失败：temporary failure");
  client.close();
});
