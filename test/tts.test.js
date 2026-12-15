const test = require("node:test");
const assert = require("node:assert/strict");
const EventEmitter = require("events");
const WebSocket = require("ws");
const { BailianTts } = require("../app/bailian-tts");
const { SpeechOutput, cleanText } = require("../app/tts");

class FakeSocket extends EventEmitter {
  constructor(url, options) {
    super();
    this.url = url;
    this.options = options;
    this.readyState = WebSocket.CONNECTING;
    this.sent = [];
    queueMicrotask(() => {
      this.readyState = WebSocket.OPEN;
      this.emit("open");
    });
  }
  send(payload) {
    this.sent.push(JSON.parse(payload));
  }
  close() {
    this.readyState = WebSocket.CLOSED;
    this.emit("close");
  }
  terminate() {
    this.close();
  }
}

test("cleanText strips markdown code blocks, links and formatting symbols", () => {
  const raw =
    "### 标题\n看这里 [文档](https://example.com) 和 `code`。\n```js\nconsole.log(1)\n```\n- **重点**";
  const cleaned = cleanText(raw);
  assert.doesNotMatch(cleaned, /###|https?:\/\/|```|\*\*|`/);
  assert.match(cleaned, /标题/);
  assert.match(cleaned, /文档/);
  assert.match(cleaned, /重点/);
});

test("BailianTts queues text until task-started, forwards binary audio and cancels cleanly", async () => {
  const sockets = [];
  const audioChunks = [];
  let doneCount = 0;
  const tts = new BailianTts({
    apiKey: "sk-test",
    config: {
      model: "cosyvoice-v3-flash",
      voice: "longanyang",
      region: "cn-beijing",
    },
    Socket: class extends FakeSocket {
      constructor(u, o) {
        super(u, o);
        sockets.push(this);
      }
    },
    onAudio: (buf) => audioChunks.push(buf),
    onDone: () => {
      doneCount += 1;
    },
  });

  await tts.start("task-1");
  tts.text("你好世界。");
  tts.end();
  const ws = sockets[0];
  assert.equal(ws.sent.length, 1);
  assert.equal(ws.sent[0].header.action, "run-task");

  ws.emit(
    "message",
    JSON.stringify({ header: { event: "task-started", task_id: "task-1" } }),
    false,
  );
  assert.equal(ws.sent.length, 3);
  assert.equal(ws.sent[1].header.action, "continue-task");
  assert.equal(ws.sent[1].payload.input.text, "你好世界。");
  assert.equal(ws.sent[2].header.action, "finish-task");

  ws.emit("message", Buffer.from([1, 2, 3, 4]), true);
  assert.equal(audioChunks.length, 1);
  assert.deepEqual(audioChunks[0], Buffer.from([1, 2, 3, 4]));

  ws.emit(
    "message",
    JSON.stringify({ header: { event: "task-finished", task_id: "task-1" } }),
    false,
  );
  assert.equal(doneCount, 1);

  await tts.start("task-2");
  ws.emit(
    "message",
    JSON.stringify({ header: { event: "task-started", task_id: "task-2" } }),
    false,
  );
  tts.cancel();
  const last = ws.sent[ws.sent.length - 1];
  assert.equal(last.header.action, "finish-task");
  assert.equal(last.payload.input.directive, "cancel");
  tts.close();
});

test("SpeechOutput deduplicates delta/finish, drops stale frames and holds echo guard", async () => {
  const events = [];
  const clientCalls = [];
  let hooks;
  const output = new SpeechOutput({
    getConfig: () => ({
      enabled: true,
      stream: true,
      sampleRate: 24000,
      echoGuardMs: 40,
    }),
    getKey: () => "sk-test",
    emit: (phase, payload) => events.push({ phase, ...payload }),
    createClient: (opts) => {
      hooks = opts;
      return {
        update: () => {},
        start: (id) => clientCalls.push(["start", id]),
        text: (t) => clientCalls.push(["text", t]),
        end: () => clientCalls.push(["end"]),
        cancel: () => clientCalls.push(["cancel"]),
        close: () => clientCalls.push(["close"]),
      };
    },
  });

  const turn = output.beginTurn();
  output.delta("第一句完成。");
  output.finish("第一句完成。第二句收尾");
  const texts = clientCalls.filter(([k]) => k === "text").map(([, v]) => v);
  assert.deepEqual(texts, ["第一句完成。", "第二句收尾"]);
  assert.equal(output.gating(), true);

  hooks.onAudio(Buffer.from([9, 8]), output.activeTaskId);
  assert.equal(
    events.some((e) => e.phase === "audio" && e.turn === turn),
    true,
  );

  hooks.onDone(output.activeTaskId);
  output.onPlaybackEnded(turn);
  assert.equal(output.active, false);
  assert.equal(output.gating(), true);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(output.gating(), false);

  output.stop();
  hooks.onAudio(Buffer.from([7, 6]), "stale-task");
  assert.equal(events.filter((e) => e.phase === "audio").length, 1);
});
