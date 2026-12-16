const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { setImmediate: flush } = require("node:timers/promises");
const { Gemini } = require("../app/gemini");
const Live = require("../app/realtime");
const ChatCompletions = require("../app/chat-completions");
const { defaults } = require("../app/providers");

const image = "data:image/jpeg;base64,";
const blue = image + "Ymx1ZQ==";
const red = image + "cmVk";
const label = [{ action: "label", x: 500, y: 500, text: "Red" }];

class GeminiSocket extends EventEmitter {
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

function gemini(t, provider = "gemini", options = {}) {
  const events = [];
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
      done: (text) => events.push(text),
      error: (text) => events.push(text),
      act: async (steps) => {
        events.push(steps);
        return "Executed";
      },
      ...options,
    },
    GeminiSocket,
  );
  t.after(() => bot.close());
  return { bot, events, cancelled: () => cancelled };
}

async function startGemini(bot) {
  const ready = bot.voiceReady();
  const ws = bot.ws;
  ws.open();
  if (!bot.direct) ws.message({ type: "session.created" });
  ws.message(bot.direct ? { setupComplete: {} } : { type: "session.updated" });
  await ready;
  return ws;
}

test("Gemini Live setup injects precision control rules into the system prompt", async (t) => {
  const { bot } = gemini(t);
  const ws = await startGemini(bot);
  const text = ws.sent[0].setup.systemInstruction.parts[0].text;
  assert.match(text, /精准操控规则/);
  assert.match(text, /focus_window/);
  assert.match(text, /maximize_window/);
  assert.match(text, /close_window/);
  assert.match(text, /list_windows/);
  assert.match(text, /alt\+f4/);
  assert.match(text, /Foreground/);
  assert.match(text, /test preferences/);
  assert.doesNotMatch(text, /Ask before sending/);
  assert.match(text, /desktop tool/);
});

test("Gemini Live passes structured act results through unchanged and falls back only when empty", async (t) => {
  const structured =
    "OK: click(100,200) | Foreground: chrome | Windows:\n- chrome";
  const { bot } = gemini(t, "gemini", {
    act: async () => structured,
  });
  const ws = await startGemini(bot);
  await bot.ask("click");
  ws.message({
    toolCall: {
      functionCalls: [{ id: "one", name: "desktop", args: { steps: label } }],
    },
  });
  await flush();
  await flush();
  const responses = ws.sent.filter((event) => event.toolResponse);
  assert.equal(
    responses.at(-1).toolResponse.functionResponses[0].response.output,
    structured,
  );

  const empty = gemini(t, "gemini", { act: async () => "" });
  const ws2 = await startGemini(empty.bot);
  await empty.bot.ask("click");
  ws2.message({
    toolCall: {
      functionCalls: [{ id: "two", name: "desktop", args: { steps: label } }],
    },
  });
  await flush();
  await flush();
  const emptyResponses = ws2.sent.filter((event) => event.toolResponse);
  assert.equal(
    emptyResponses.at(-1).toolResponse.functionResponses[0].response.output,
    "Executed",
  );
});

test("Gemini Live pauses idle frames and resumes on audio or speech", async (t) => {
  const { bot } = gemini(t);
  const ws = await startGemini(bot);
  const audio = Buffer.alloc(bot.rate / 25);
  bot.audio(audio);
  await flush();
  assert.equal(bot.screen.continuous, true);
  assert.ok(bot.screen.timer);
  ws.message({ serverContent: { turnComplete: true } });
  assert.equal(bot.screen.continuous, false);
  assert.equal(bot.screen.timer, null);
  ws.message({ voiceActivity: { type: "ACTIVITY_START" } });
  await flush();
  assert.equal(bot.screen.continuous, true);
  assert.ok(bot.screen.timer);
  bot.interrupt();
  assert.equal(bot.screen.continuous, false);
  assert.equal(bot.screen.timer, null);
  bot.audio(audio);
  await flush();
  assert.equal(bot.screen.continuous, true);
  assert.ok(bot.screen.timer);
});

test("Gemini interrupt keeps an open socket instead of reconnecting", async (t) => {
  const { bot, cancelled } = gemini(t);
  const ws = await startGemini(bot);
  await bot.ask("What color?");
  bot.interrupt();
  assert.equal(bot.ws, ws);
  assert.equal(ws.readyState, 1);
  assert.equal(bot.turn, null);
  assert.equal(bot.screen.continuous, false);
  assert.equal(cancelled(), 1);
});

test("OpenRouter ask uses the latest frame without waiting for the throttle", async (t) => {
  let view = blue;
  const { bot } = gemini(t, "routerlive", { frame: async () => view });
  const ws = await startGemini(bot);
  bot.audio(Buffer.alloc(bot.rate / 25));
  await flush();
  view = red;
  const started = performance.now();
  await bot.ask("What changed?");
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 500, "on-demand frame waited " + elapsed + "ms");
  const images = ws.sent
    .filter((event) => event.item?.content?.[0]?.type === "input_image")
    .map((event) => event.item.content[0].image_url);
  assert.equal(images[0], blue);
  assert.ok(images.includes(red));
});

test("OpenRouter tool follow-up uses the latest frame without throttle", async (t) => {
  let view = blue;
  const actions = [];
  const { bot } = gemini(t, "routerlive", {
    frame: async () => view,
    act: async (steps) => {
      actions.push(steps);
      return "Executed";
    },
  });
  const ws = await startGemini(bot);
  bot.audio(Buffer.alloc(bot.rate / 25));
  await flush();
  ws.message({ type: "input_audio_buffer.speech_stopped" });
  ws.message({
    type: "conversation.item.input_audio_transcription.completed",
    transcript: "Label the screen",
  });
  view = red;
  const started = performance.now();
  ws.message({
    type: "response.done",
    response: {
      status: "completed",
      output: [
        {
          type: "function_call",
          name: "desktop",
          status: "completed",
          call_id: "a",
          arguments: JSON.stringify({ steps: label }),
        },
      ],
    },
  });
  await flush();
  await flush();
  const elapsed = performance.now() - started;
  assert.deepEqual(actions, [label]);
  assert.ok(elapsed < 500, "tool follow-up waited " + elapsed + "ms");
  const images = ws.sent
    .filter((event) => event.item?.content?.[0]?.type === "input_image")
    .map((event) => event.item.content[0].image_url);
  assert.ok(images.includes(red));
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

function live() {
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
  return { client, ws: client.ws };
}

const responseDone = (turn) => ({
  type: "response.done",
  response: {
    metadata: { turn: String(turn) },
    status: "completed",
    output: [],
  },
});

test("Realtime deletes older image items after response.done and keeps the latest", async () => {
  const { client, ws } = live();
  ws.open();
  await client.ask("first");
  await client.receive({
    type: "conversation.item.created",
    item: { id: "img-1", content: [{ type: "input_image" }] },
  });
  await client.receive(responseDone(1));
  await client.ask("second");
  await client.receive({
    type: "conversation.item.created",
    item: { id: "img-2", content: [{ type: "input_image" }] },
  });
  await client.receive(responseDone(2));
  assert.deepEqual(
    ws.sent.filter((event) => event.type === "conversation.item.delete"),
    [{ type: "conversation.item.delete", item_id: "img-1" }],
  );
  assert.deepEqual(client.images, ["img-2"]);
});

test("Realtime tracks client image IDs even without item.created events", async () => {
  const { client, ws } = live();
  ws.open();
  await client.ask("first");
  await client.ask("second");
  const ids = ws.sent
    .filter((event) => event.item?.content?.[0]?.type === "input_image")
    .map((event) => event.item.id);
  await client.receive(responseDone(2));
  assert.deepEqual(
    ws.sent.filter((event) => event.type === "conversation.item.delete"),
    [{ type: "conversation.item.delete", item_id: ids[0] }],
  );
  assert.equal(client.images.at(-1), ids.at(-1));
});

class Bailian extends ChatCompletions {
  static label = "Bailian";
  static endpoint = "https://dashscope.example/v1/chat/completions";
}

function chat(t, request) {
  const events = [];
  const errors = [];
  const client = new Bailian(
    "test-key",
    {
      model: "qwen3-vl",
      preferences: "",
      arm() {},
      cancel() {},
      status() {},
      done: (text) => events.push(text),
      error: (text) => errors.push(text),
      frame: async () => blue,
      act: async (steps) => {
        events.push(steps);
        return "Executed";
      },
    },
    request,
  );
  t.after(() => client.close());
  return { client, events, errors };
}

test("chat completions strips reasoning fields before continuing a tool turn", async (t) => {
  const requests = [];
  const { client, events } = chat(t, async (_, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    if (requests.length === 1)
      return Response.json({
        choices: [
          {
            message: {
              role: "assistant",
              content: null,
              reasoning_content: "hidden reasoning",
              tool_calls: [
                {
                  id: "call-1",
                  type: "function",
                  function: {
                    name: "desktop",
                    arguments: JSON.stringify({
                      steps: [{ action: "scroll", dy: 100 }],
                    }),
                  },
                },
              ],
            },
          },
        ],
      });
    return Response.json({
      choices: [
        {
          message: {
            role: "assistant",
            content: "Done",
            reasoning_content: "late reasoning",
          },
        },
      ],
    });
  });
  await client.ask("scroll down");
  assert.equal(requests.length, 2);
  const assistant = requests[1].messages.find(
    (message) => message.role === "assistant",
  );
  assert.deepEqual(Object.keys(assistant).sort(), [
    "content",
    "role",
    "tool_calls",
  ]);
  assert.equal(assistant.content, null);
  assert.equal(assistant.reasoning_content, undefined);
  assert.equal(requests[1].messages.at(-1).role, "user");
  assert.equal(requests[1].messages.at(-2).role, "tool");
  assert.ok(!JSON.stringify(requests[1]).includes("reasoning_content"));
  assert.deepEqual(events, [[{ action: "scroll", dy: 100 }], "Done"]);
  assert.equal(client.history.length, 2);
  assert.deepEqual(Object.keys(client.history.at(-1)).sort(), [
    "content",
    "role",
  ]);
  assert.ok(!JSON.stringify(client.history).includes("reasoning_content"));
});

test("chat completions keeps only the last three exchanges in history", async (t) => {
  let replies = 0;
  const { client } = chat(t, async () =>
    Response.json({
      choices: [
        { message: { role: "assistant", content: "reply " + ++replies } },
      ],
    }),
  );
  await client.ask("one");
  await client.ask("two");
  await client.ask("three");
  await client.ask("four");
  assert.equal(client.history.length, 6);
  assert.equal(client.history[0].content, "two");
  assert.equal(client.history.at(-1).content, "reply 4");
});

test("chat completions surfaces a truncated server error message", async (t) => {
  const long = "x".repeat(300);
  const errors = [];
  const client = new Bailian(
    "test-key",
    {
      model: "qwen3-vl",
      preferences: "",
      arm() {},
      cancel() {},
      status() {},
      done() {},
      error: (text) => errors.push(text),
      frame: async () => blue,
      act: async () => "Executed",
    },
    async () =>
      new Response(JSON.stringify({ error: { message: long } }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }),
  );
  t.after(() => client.close());
  await client.ask("hello");
  assert.deepEqual(errors, ["Bailian returned 400: " + long.slice(0, 160)]);
});

test("chat completions appends the closed-loop automation prompt in flat tool mode", async (t) => {
  const requests = [];
  const actions = [];
  const { client, events } = chat(t, async (_, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    if (requests.length === 1)
      return Response.json({
        choices: [
          {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "call-open",
                  type: "function",
                  function: {
                    name: "desktop",
                    arguments: JSON.stringify({
                      action: "open",
                      text: "browser",
                    }),
                  },
                },
              ],
            },
          },
        ],
      });
    if (requests.length === 2)
      return Response.json({
        choices: [
          {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "call-focus",
                  type: "function",
                  function: {
                    name: "desktop",
                    arguments: JSON.stringify({
                      action: "press",
                      text: "primary+l",
                    }),
                  },
                },
              ],
            },
          },
        ],
      });
    return Response.json({
      choices: [
        { message: { role: "assistant", content: "已为你搜索今日新闻" } },
      ],
    });
  });
  client.act = async (steps) => {
    actions.push(steps);
    return "Executed";
  };
  await client.ask("我想看新闻");
  assert.equal(requests.length, 3);
  for (const body of requests) {
    const system = body.messages[0].content;
    assert.ok(system.includes(ChatCompletions.flatAutomationPrompt));
    assert.ok(system.includes("全自动桌面执行助手"));
    assert.ok(system.includes("绝不输入密码"));
    assert.ok(system.includes("不运行终端命令"));
    assert.ok(system.includes("未经用户明确确认绝不发送、支付、删除"));
    assert.equal(body.tools[0].function.name, "desktop");
    assert.deepEqual(body.tools[0].function.parameters.required, ["action"]);
  }
  assert.deepEqual(actions, [
    [{ action: "open", text: "browser" }],
    [{ action: "press", text: "primary+l" }],
  ]);
  assert.equal(
    requests[1].messages.at(-1).content[0].text,
    "Updated screen after your actions.",
  );
  assert.equal(
    requests[2].messages.at(-1).content[0].text,
    "Updated screen after your actions.",
  );
  assert.equal(requests[2].messages.at(-2).role, "tool");
  assert.equal(requests[2].messages.at(-2).content, "Executed");
  assert.equal(events.at(-1), "已为你搜索今日新闻");
});

test("chat completions keeps the batch tool and base prompt for non-flat models", async (t) => {
  const requests = [];
  class Generic extends ChatCompletions {
    static label = "Gateway";
    static endpoint = "https://gateway.example/v1/chat/completions";
  }
  const client = new Generic(
    "test-key",
    {
      model: "gpt-4o",
      preferences: "",
      arm() {},
      cancel() {},
      status() {},
      done() {},
      error() {},
      frame: async () => blue,
      act: async () => "Executed",
    },
    async (_, options) => {
      requests.push(JSON.parse(options.body));
      return Response.json({
        choices: [{ message: { role: "assistant", content: "Done" } }],
      });
    },
  );
  t.after(() => client.close());
  await client.ask("hello");
  assert.equal(requests.length, 1);
  const body = requests[0];
  assert.ok(!body.messages[0].content.includes("全自动桌面执行助手"));
  assert.ok(
    !body.messages[0].content.includes(ChatCompletions.flatAutomationPrompt),
  );
  assert.deepEqual(body.tools[0].function.parameters.required, ["steps"]);
});

test("chat completions treats DashScope URLs as flat tool mode even for other models", async (t) => {
  const requests = [];
  class DashScope extends ChatCompletions {
    static label = "Bailian";
    static endpoint =
      "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";
  }
  const client = new DashScope(
    "test-key",
    {
      model: "qwen-max",
      preferences: "",
      arm() {},
      cancel() {},
      status() {},
      done() {},
      error() {},
      frame: async () => blue,
      act: async () => "Executed",
    },
    async (_, options) => {
      requests.push(JSON.parse(options.body));
      return Response.json({
        choices: [{ message: { role: "assistant", content: "Done" } }],
      });
    },
  );
  t.after(() => client.close());
  await client.ask("hello");
  assert.equal(requests.length, 1);
  assert.ok(
    requests[0].messages[0].content.includes(
      ChatCompletions.flatAutomationPrompt,
    ),
  );
  assert.deepEqual(requests[0].tools[0].function.parameters.required, [
    "action",
  ]);
});
