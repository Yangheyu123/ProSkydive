const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { setImmediate: flush } = require("node:timers/promises");
const { Gemini, detectGoal } = require("../app/gemini");
const { defaults } = require("../app/providers");

const image = "data:image/jpeg;base64,";
const blue = image + "Ymx1ZQ==",
  red = image + "cmVk";

class Socket extends EventEmitter {
  readyState = 0;
  sent = [];
  constructor(url, options) {
    super();
    this.url = url;
    this.headers = options.headers;
  }
  open() {
    this.readyState = 1;
    this.emit("open");
  }
  send(json) {
    assert.equal(this.readyState, 1);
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

function setup(t, provider = "gemini", options = {}) {
  const actions = [],
    answers = [],
    errors = [];
  let cancelled = 0;
  const bot = new Gemini(
    provider === "gemini" ? "google-test" : "sk-or-test",
    {
      provider,
      model: defaults[provider],
      preferences: "test preferences",
      frame: async () => blue,
      arm() {},
      cancel() {
        cancelled++;
      },
      status() {},
      done: (s) => answers.push(s),
      error: (s) => errors.push(s),
      act: async (steps) => {
        actions.push(steps);
        return "Executed";
      },
      ...options,
    },
    Socket,
  );
  t.after(() => bot.close());
  return {
    bot,
    actions,
    answers,
    errors,
    cancelled: () => cancelled,
  };
}

async function start(bot) {
  const ready = bot.voiceReady();
  const ws = bot.ws;
  ws.open();
  if (!bot.direct) ws.message({ type: "session.created" });
  ws.message(bot.direct ? { setupComplete: {} } : { type: "session.updated" });
  await ready;
  return ws;
}

const contents = (ws) => ws.sent.filter((m) => m.clientContent);
const toolResponses = (ws) => ws.sent.filter((m) => m.toolResponse);
const textItems = (ws) =>
  ws.sent.filter((m) => m.item?.content?.[0]?.type === "input_text");

test("goal detection separates chained action requests from conversation", () => {
  const multi = detectGoal("打开浏览器，搜索 opensky，然后点开第一个结果");
  assert.equal(multi.isAction, true);
  assert.equal(multi.isMultiStep, true);
  assert.equal(multi.goal, "打开浏览器，搜索 opensky，然后点开第一个结果");
  const single = detectGoal("点击发送按钮");
  assert.equal(single.isAction, true);
  assert.equal(single.isMultiStep, false, "发送 names the button, not a step");
  const repeated = detectGoal("把浏览器再打开一次");
  assert.equal(repeated.isMultiStep, false, "one action with an adverb");
  const english = detectGoal("open the browser and then search for cats");
  assert.equal(english.isAction, true);
  assert.equal(english.isMultiStep, true);
  const control = detectGoal("click the send button");
  assert.equal(control.isMultiStep, false);
  assert.equal(detectGoal("什么是黑洞？"), null);
  assert.equal(detectGoal("What color is this?"), null);
  assert.equal(detectGoal(""), null);
  assert.equal(detectGoal(null), null);
});

test("a NON_BLOCKING turn keeps running so a second tool call completes both steps", async (t) => {
  const { bot, actions, answers, errors } = setup(t);
  const ws = await start(bot);
  await bot.ask("打开浏览器，搜索 opensky，然后点开第一个结果");
  // The originating turn completes before the tool response (NON_BLOCKING),
  // while the first batch is still running.
  ws.message({
    toolCall: {
      functionCalls: [
        {
          id: "s1",
          name: "desktop",
          args: { steps: [{ action: "open", text: "browser" }] },
        },
      ],
    },
  });
  ws.message({ serverContent: { turnComplete: true } });
  await flush();
  assert.equal(actions.length, 1);
  assert.equal(toolResponses(ws).length, 1);
  // The follow-up turn calls the tool again.
  ws.message({
    toolCall: {
      functionCalls: [
        {
          id: "s2",
          name: "desktop",
          args: { steps: [{ action: "click", x: 500, y: 500 }] },
        },
      ],
    },
  });
  ws.message({ serverContent: { turnComplete: true } });
  await flush();
  assert.equal(toolResponses(ws).length, 2);
  ws.message({
    serverContent: {
      outputTranscription: { text: "已完成。" },
      turnComplete: true,
    },
  });
  await flush();
  assert.deepEqual(actions, [
    [{ action: "open", text: "browser" }],
    [{ action: "click", x: 500, y: 500 }],
  ]);
  assert.deepEqual(answers, ["已完成。"]);
  assert.deepEqual(errors, []);
});

test("a text-only reply to an action request gets nudged into calling the desktop tool", async (t) => {
  const { bot, actions, answers, errors } = setup(t);
  const ws = await start(bot);
  await bot.ask("点击发送按钮");
  ws.message({
    serverContent: {
      outputTranscription: { text: "好的，收到。" },
      turnComplete: true,
    },
  });
  await flush();
  assert.deepEqual(actions, []);
  assert.deepEqual(answers, [], "the turn must stay open for the nudge");
  assert.equal(bot.turn.nudges, 1);
  const sent = contents(ws);
  assert.equal(sent.length, 2);
  const nudge = sent[1].clientContent.turns[0].parts;
  assert.equal(nudge[0].inlineData.data, "Ymx1ZQ==", "nudge carries a frame");
  assert.match(nudge[1].text, /还没有执行任何桌面操作/);
  assert.match(nudge[1].text, /desktop/);
  assert.match(nudge[1].text, /点击发送按钮/);
  // The nudged model now calls the tool and the turn closes normally.
  ws.message({
    toolCall: {
      functionCalls: [
        {
          id: "n1",
          name: "desktop",
          args: { steps: [{ action: "click", x: 500, y: 500 }] },
        },
      ],
    },
  });
  ws.message({ serverContent: { turnComplete: true } });
  await flush();
  assert.equal(actions.length, 1);
  ws.message({
    serverContent: {
      outputTranscription: { text: "已点击发送。" },
      turnComplete: true,
    },
  });
  await flush();
  assert.equal(contents(ws).length, 2, "a single-step goal stops after one");
  assert.deepEqual(
    answers,
    // The turn transcript accumulates across the continuation.
    ["好的，收到。已点击发送。"],
  );
  assert.deepEqual(errors, []);
});

test("OpenRouter turns get the same continuation nudge", async (t) => {
  const { bot, actions, answers, errors } = setup(t, "routerlive");
  const ws = await start(bot);
  await bot.ask("点击发送按钮");
  assert.equal(textItems(ws).length, 1);
  ws.message({
    type: "response.output_audio_transcript.delta",
    delta: "好的。",
  });
  ws.message({ type: "response.done", response: { status: "completed" } });
  await flush();
  assert.deepEqual(answers, []);
  assert.deepEqual(actions, []);
  assert.equal(bot.turn.nudges, 1);
  assert.equal(textItems(ws).length, 2);
  const follow = ws.sent.at(-2);
  assert.equal(follow.item.content[0].type, "input_text");
  assert.match(follow.item.content[0].text, /还没有执行任何桌面操作/);
  assert.equal(ws.sent.at(-1).type, "response.create");
  ws.message({
    type: "response.done",
    response: {
      status: "completed",
      output: [
        {
          type: "function_call",
          name: "desktop",
          status: "completed",
          call_id: "r1",
          arguments: JSON.stringify({
            steps: [{ action: "click", x: 500, y: 500 }],
          }),
        },
      ],
    },
  });
  await flush();
  await flush();
  assert.equal(actions.length, 1);
  ws.message({
    type: "response.output_audio_transcript.delta",
    delta: "已点击。",
  });
  ws.message({ type: "response.done", response: { status: "completed" } });
  await flush();
  assert.deepEqual(
    answers,
    // The turn transcript accumulates across the continuation.
    ["好的。已点击。"],
  );
  assert.deepEqual(errors, []);
});

test("a multi-step goal that stops after one tool round is nudged once to continue", async (t) => {
  const { bot, actions, answers, errors } = setup(t);
  const ws = await start(bot);
  await bot.ask("打开浏览器，搜索 opensky，然后点开第一个结果");
  ws.message({
    toolCall: {
      functionCalls: [
        {
          id: "m1",
          name: "desktop",
          args: { steps: [{ action: "open", text: "browser" }] },
        },
      ],
    },
  });
  ws.message({ serverContent: { turnComplete: true } });
  await flush();
  ws.message({
    serverContent: {
      outputTranscription: { text: "已打开浏览器。" },
      turnComplete: true,
    },
  });
  await flush();
  let sent = contents(ws);
  assert.equal(sent.length, 2);
  assert.match(sent[1].clientContent.turns[0].parts[1].text, /目标尚未完成/);
  assert.match(sent[1].clientContent.turns[0].parts[1].text, /desktop/);
  ws.message({
    toolCall: {
      functionCalls: [
        {
          id: "m2",
          name: "desktop",
          args: { steps: [{ action: "click", x: 500, y: 500 }] },
        },
      ],
    },
  });
  ws.message({ serverContent: { turnComplete: true } });
  await flush();
  ws.message({
    serverContent: {
      outputTranscription: { text: "已完成，全部步骤执行完毕。" },
      turnComplete: true,
    },
  });
  await flush();
  sent = contents(ws);
  assert.equal(sent.length, 2, "the completion phrase ends without a nudge");
  assert.deepEqual(actions, [
    [{ action: "open", text: "browser" }],
    [{ action: "click", x: 500, y: 500 }],
  ]);
  assert.deepEqual(
    answers,
    // The turn transcript accumulates across the continuation.
    ["已打开浏览器。已完成，全部步骤执行完毕。"],
  );
  assert.equal(bot.turn, null);
  assert.deepEqual(errors, []);
});

test("a pure conversation question never triggers a continuation nudge", async (t) => {
  const { bot, actions, answers } = setup(t);
  const ws = await start(bot);
  await bot.ask("什么是黑洞？");
  ws.message({
    serverContent: {
      outputTranscription: { text: "黑洞是一种天体。" },
      turnComplete: true,
    },
  });
  await flush();
  assert.deepEqual(answers, ["黑洞是一种天体。"]);
  assert.equal(contents(ws).length, 1);
  assert.equal(toolResponses(ws).length, 0);
  assert.deepEqual(actions, []);
  assert.equal(bot.turn, null);
});

test("interrupt during a pending continuation does nothing late", async (t) => {
  const pending = [];
  const { bot, actions, answers, errors, cancelled } = setup(t, "gemini", {
    frame: () => new Promise((resolve) => pending.push(resolve)),
  });
  const ws = await start(bot);
  const asking = bot.ask("点击发送按钮");
  await flush();
  pending.shift()(blue);
  await asking;
  ws.message({
    serverContent: {
      outputTranscription: { text: "好的。" },
      turnComplete: true,
    },
  });
  await flush();
  assert.equal(bot.turn.nudges, 1);
  bot.interrupt();
  assert.equal(bot.turn, null);
  assert.equal(cancelled(), 1);
  // The frame the nudge was waiting on arrives after the interrupt.
  pending.shift()(blue);
  await flush();
  assert.equal(contents(ws).length, 1);
  assert.deepEqual(answers, []);
  assert.deepEqual(errors, []);
  assert.deepEqual(actions, []);
});

test("close during a pending continuation aborts cleanly", async (t) => {
  const pending = [];
  const { bot, actions, answers, errors } = setup(t, "gemini", {
    frame: () => new Promise((resolve) => pending.push(resolve)),
  });
  const ws = await start(bot);
  const asking = bot.ask("点击发送按钮");
  await flush();
  pending.shift()(blue);
  await asking;
  ws.message({
    serverContent: {
      outputTranscription: { text: "好的。" },
      turnComplete: true,
    },
  });
  await flush();
  assert.equal(bot.turn.nudges, 1);
  bot.close();
  pending.shift()(red);
  await flush();
  assert.equal(bot.closed, true);
  assert.equal(contents(ws).length, 1);
  assert.deepEqual(answers, []);
  assert.deepEqual(errors, []);
  assert.deepEqual(actions, []);
});
