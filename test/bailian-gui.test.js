const test = require("node:test");
const assert = require("node:assert/strict");
const BailianGuiExecutor = require("../app/bailian-gui");
const { parseGuiAction } = require("../app/bailian-gui");

const json = (data, init) => Response.json(data, init);
const reply = (message) => json({ choices: [{ message }] });
const toolCall = (args, id = "call_1") => ({
  role: "assistant",
  content: null,
  tool_calls: [
    {
      id,
      type: "function",
      function: {
        name: "desktop",
        arguments: typeof args === "string" ? args : JSON.stringify(args),
      },
    },
  ],
});
const frame = async () => "data:image/png;base64,FRAME";

test("parseGuiAction normalizes flatTool calls and validates coordinates", () => {
  const parsed = parseGuiAction(
    toolCall({ action: "click", x: "500", y: 500 }),
  );
  assert.deepEqual(parsed, {
    done: false,
    steps: [{ action: "click", x: 500, y: 500 }],
    toolCallId: "call_1",
  });
  const multi = parseGuiAction(
    toolCall({
      steps: [
        { action: "move", x: 100, y: 200 },
        { action: "press", text: "primary+l" },
      ],
    }),
  );
  assert.deepEqual(multi.steps, [
    { action: "move", x: 100, y: 200 },
    { action: "press", text: "primary+l" },
  ]);
});

test("parseGuiAction understands gui-plus JSON GUI action formats", () => {
  const fenced = parseGuiAction({
    content:
      '```json\n{"thought":"click center","action":"CLICK","parameters":{"x":500,"y":500}}\n```',
  });
  assert.deepEqual(fenced, {
    done: false,
    steps: [{ action: "click", x: 500, y: 500 }],
    toolCallId: null,
  });

  const coordinate = parseGuiAction(
    '{"action":"DOUBLE_CLICK","parameters":{"coordinate":[250,750]}}',
  );
  assert.deepEqual(coordinate.steps, [
    { action: "double_click", x: 250, y: 750 },
  ]);

  const typed = parseGuiAction(
    '{"action":"TYPE","parameters":{"content":"今日新闻"}}',
  );
  assert.deepEqual(typed.steps, [{ action: "type", text: "今日新闻" }]);

  const scrolled = parseGuiAction(
    '{"action":"scroll","parameters":{"direction":"up","amount":400}}',
  );
  assert.deepEqual(scrolled.steps, [{ action: "scroll", dy: -400 }]);

  const prefixed = parseGuiAction(
    'Next action: {"action":"OPEN","parameters":{"app":"Chrome"}}',
  );
  assert.deepEqual(prefixed.steps, [{ action: "open", text: "chrome" }]);
});

test("parseGuiAction recognizes done summaries from JSON and plain text", () => {
  assert.deepEqual(
    parseGuiAction({
      content: '{"action":"DONE","parameters":{"summary":"已打开浏览器"}}',
    }),
    { done: true, summary: "已打开浏览器" },
  );
  assert.deepEqual(
    parseGuiAction({ content: '{"done":true,"summary":"完成"}' }),
    {
      done: true,
      summary: "完成",
    },
  );
  assert.deepEqual(
    parseGuiAction({ role: "assistant", content: "已为你完成任务。" }),
    {
      done: true,
      summary: "已为你完成任务。",
    },
  );
  assert.deepEqual(parseGuiAction({ action: "finish", summary: "好了" }), {
    done: true,
    summary: "好了",
  });
});

test("parseGuiAction enforces tool and action safety boundaries", () => {
  assert.throws(
    () => parseGuiAction(toolCall({ action: "launch_missile" })),
    /Unsupported action/,
  );
  assert.throws(
    () => parseGuiAction(toolCall({ action: "click", x: 1500, y: 0 })),
    /Invalid position/,
  );
  assert.throws(
    () => parseGuiAction(toolCall({ action: "open", text: "terminal" })),
    /Unsupported app/,
  );
  assert.throws(
    () => parseGuiAction(toolCall({ action: "record", seconds: 30 })),
    /Record 1/,
  );
  assert.throws(
    () => parseGuiAction({ content: '{"action":"shell","text":"rm -rf"}' }),
    /Unsupported action/,
  );
  assert.throws(
    () =>
      parseGuiAction({
        tool_calls: [
          {
            id: "call_bad",
            type: "function",
            function: { name: "other", arguments: "{}" },
          },
        ],
      }),
    /Unsupported tool request/,
  );
  assert.throws(
    () =>
      parseGuiAction({
        tool_calls: [
          {
            id: "call_bad",
            type: "function",
            function: { name: "desktop", arguments: "{}" },
          },
        ],
      }),
    /Invalid GUI action/,
  );
  assert.throws(
    () => parseGuiAction({ content: '{"action":"click",' }),
    /Invalid GUI action/,
  );
  assert.throws(() => parseGuiAction({ content: "   " }), /No action/);
});

test("BailianGuiExecutor runs an autonomous multi-step loop with only the latest screenshot", async () => {
  const requests = [];
  const frames = [];
  const actions = [];
  const statuses = [];
  const secret = "sk-secret-test-key";
  const request = async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url, init, body });
    if (requests.length === 1)
      return reply(toolCall({ action: "click", x: 500, y: 500 }, "call_1"));
    if (requests.length === 2)
      return reply(toolCall({ action: "press", text: "primary+l" }, "call_2"));
    return reply({ role: "assistant", content: "已为你搜索今日新闻。" });
  };
  const executor = new BailianGuiExecutor({
    apiKey: secret,
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1/",
    request,
  });
  let frameCount = 0;
  const summary = await executor.run("搜索今日新闻", {
    frame: async (live) => {
      frames.push(live);
      frameCount++;
      return "data:image/jpeg;base64,FRAME" + frameCount;
    },
    act: async (steps) => {
      actions.push(steps);
      return "ok:" + steps[0].action;
    },
    status: (text) => statuses.push(text),
  });
  assert.equal(summary, "已为你搜索今日新闻。");
  assert.deepEqual(frames, [true, true, true]);
  assert.equal(requests.length, 3);
  assert.equal(
    requests[0].url,
    "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
  );
  assert.equal(requests[0].init.method, "POST");
  assert.equal(requests[0].init.redirect, "error");
  assert.equal(requests[0].init.headers.Authorization, "Bearer " + secret);
  assert.equal(requests[0].body.model, "gui-plus");
  assert.equal(requests[0].body.tools[0].function.name, "desktop");
  assert.match(requests[0].body.messages[0].content, /精准操控规则/);
  assert.match(requests[0].body.messages[0].content, /focus_window/);
  assert.match(requests[0].body.messages[0].content, /alt\+f4/);
  assert.match(requests[0].body.messages[0].content, /Foreground/);
  assert.deepEqual(actions, [
    [{ action: "click", x: 500, y: 500 }],
    [{ action: "press", text: "primary+l" }],
  ]);
  for (const req of requests) {
    let images = 0;
    for (const message of req.body.messages) {
      if (!Array.isArray(message.content)) continue;
      for (const part of message.content) {
        if (part.type === "image_url") images++;
      }
    }
    assert.equal(images, 1);
  }
  assert.equal(
    JSON.stringify(requests[1].body.messages).includes("FRAME1"),
    false,
  );
  assert.equal(
    requests[1].body.messages.some(
      (message) =>
        message.role === "tool" &&
        message.tool_call_id === "call_1" &&
        message.content === "ok:click",
    ),
    true,
  );
  const lastUser = [...requests[2].body.messages]
    .reverse()
    .find((message) => message.role === "user");
  assert.match(
    lastUser.content.find((part) => part.type === "image_url").image_url.url,
    /FRAME3$/,
  );
  assert.equal(
    JSON.stringify(requests.map((req) => req.body)).includes(secret),
    false,
  );
  assert.equal(JSON.stringify(statuses).includes(secret), false);
  assert(statuses.length > 0);
});

test("BailianGuiExecutor executes JSON GUI action content and feeds the result back", async () => {
  const bodies = [];
  const actions = [];
  const request = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (bodies.length === 1)
      return reply({
        role: "assistant",
        content:
          '{"thought":"click","action":"CLICK","parameters":{"x":250,"y":750}}',
      });
    return reply({ role: "assistant", content: "已点击目标。" });
  };
  const executor = new BailianGuiExecutor({ apiKey: "key", request });
  const result = await executor.run("点击目标", {
    frame,
    act: async (steps) => {
      actions.push(steps);
      return "clicked";
    },
  });
  assert.equal(result, "已点击目标。");
  assert.deepEqual(actions, [[{ action: "click", x: 250, y: 750 }]]);
  const second = bodies[1].messages;
  assert.equal(
    second.some(
      (message) =>
        message.role === "assistant" && /CLICK/.test(message.content),
    ),
    true,
  );
  assert.equal(
    second.some(
      (message) =>
        message.role === "user" &&
        JSON.stringify(message.content).includes("Action result: clicked"),
    ),
    true,
  );
});

for (const statusCode of [403, 404]) {
  test(`BailianGuiExecutor falls back to qwen3-vl-plus on ${statusCode} and caches it`, async () => {
    const models = [];
    let round = 0;
    const request = async (url, init) => {
      const body = JSON.parse(init.body);
      models.push(body.model);
      if (body.model === "gui-plus")
        return json(
          { error: { message: "model unavailable" } },
          { status: statusCode },
        );
      round++;
      if (round === 1)
        return reply(toolCall({ action: "click", x: 10, y: 20 }, "call_1"));
      return reply({ role: "assistant", content: "完成" });
    };
    const actions = [];
    const executor = new BailianGuiExecutor({ apiKey: "key", request });
    const result = await executor.run("点一下", {
      frame,
      act: async (steps) => {
        actions.push(steps);
        return "ok";
      },
    });
    assert.equal(result, "完成");
    assert.deepEqual(models, ["gui-plus", "qwen3-vl-plus", "qwen3-vl-plus"]);
    assert.equal(executor.model, "qwen3-vl-plus");
    assert.deepEqual(actions, [[{ action: "click", x: 10, y: 20 }]]);
  });
}

test("BailianGuiExecutor rejects done after only opening the browser and asks for follow-up", async () => {
  const requests = [];
  const actions = [];
  const request = async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    if (requests.length === 1)
      return reply(toolCall({ action: "open", app: "browser" }, "call_open"));
    if (requests.length === 2)
      return reply({
        role: "assistant",
        content: '{"done":true,"summary":"已打开浏览器"}',
      });
    if (requests.length === 3)
      return reply(
        toolCall({ action: "press", text: "primary+l" }, "call_address"),
      );
    return reply({
      role: "assistant",
      content: '{"done":true,"summary":"已在浏览器中搜索 GitHub"}',
    });
  };
  const executor = new BailianGuiExecutor({ apiKey: "key", request });
  const result = await executor.run("打开浏览器搜索 GitHub", {
    frame,
    act: async (steps) => {
      actions.push(steps);
      return "OK: " + steps[0].action + " | Foreground: chrome";
    },
  });
  assert.equal(result, "已在浏览器中搜索 GitHub");
  assert.equal(requests.length, 4);
  assert.deepEqual(actions, [
    [{ action: "open", text: "browser" }],
    [{ action: "press", text: "primary+l" }],
  ]);
  const third = requests[2].messages;
  const lastUser = [...third]
    .reverse()
    .find((message) => message.role === "user");
  assert.match(JSON.stringify(lastUser.content), /Browser was opened/);
  assert.equal(
    third.some(
      (message) =>
        message.role === "assistant" &&
        /已打开浏览器/.test(message.content || ""),
    ),
    true,
  );
});

test("BailianGuiExecutor stops when repeated actions make no visible change", async () => {
  const actions = [];
  const executor = new BailianGuiExecutor({
    apiKey: "key",
    request: async () =>
      reply(toolCall({ action: "click", x: 10, y: 20 }, "call_same")),
  });
  const result = await executor.run("点击目标", {
    frame,
    act: async (steps) => {
      actions.push(steps);
      return "OK: click(10,20) | Foreground: chrome [screen unchanged]";
    },
  });
  assert.match(result, /已停止/);
  assert.match(result, /没有变化/);
  assert.equal(actions.length, 2);
});

test("BailianGuiExecutor aborts immediately when the user takes over the pointer", async () => {
  const takeover = Object.assign(Error("Paused · You took control"), {
    takeover: true,
  });
  let requests = 0;
  let actions = 0;
  const executor = new BailianGuiExecutor({
    apiKey: "key",
    request: async () => {
      requests++;
      return reply(toolCall({ action: "click", x: 1, y: 2 }, "call_t"));
    },
  });
  await assert.rejects(
    () =>
      executor.run("x", {
        frame,
        act: async () => {
          actions++;
          throw takeover;
        },
      }),
    (error) => error === takeover,
  );
  assert.equal(requests, 1);
  assert.equal(actions, 1);
});

test("BailianGuiExecutor aborts immediately on paused or cancelled action errors", async () => {
  for (const message of [
    "Paused · You took control",
    "Paused · The pointer moved off target",
    "Cancelled",
  ]) {
    let requests = 0;
    let actions = 0;
    const executor = new BailianGuiExecutor({
      apiKey: "key",
      request: async () => {
        requests++;
        return reply(toolCall({ action: "click", x: 3, y: 4 }, "call_p"));
      },
    });
    await assert.rejects(
      () =>
        executor.run("x", {
          frame,
          act: async () => {
            actions++;
            throw Error(message);
          },
        }),
      (error) => error.message === message,
    );
    assert.equal(requests, 1, message);
    assert.equal(actions, 1, message);
  }
});

test("BailianGuiExecutor feeds recoverable action errors back for self-correction", async () => {
  const bodies = [];
  const actions = [];
  const request = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (bodies.length === 1)
      return reply(toolCall({ action: "click", x: 100, y: 100 }, "call_a"));
    if (bodies.length === 2)
      return reply(toolCall({ action: "click", x: 200, y: 200 }, "call_b"));
    return reply({ role: "assistant", content: "已点击目标。" });
  };
  const executor = new BailianGuiExecutor({ apiKey: "key", request });
  const result = await executor.run("点击目标", {
    frame,
    act: async (steps) => {
      actions.push(steps);
      if (actions.length === 1) throw Error("temporary failure");
      return "OK: click(200,200) | Foreground: app";
    },
  });
  assert.equal(result, "已点击目标。");
  assert.equal(actions.length, 2);
  const second = bodies[1].messages;
  const toolMessage = second.find((message) => message.role === "tool");
  assert.match(toolMessage.content, /FAILED: temporary failure/);
  assert.equal(
    second.some(
      (message) => message.role === "assistant" && message.tool_calls,
    ),
    true,
  );
});

test("BailianGuiExecutor reports errors without leaking the API key", async () => {
  const secret = "sk-do-not-leak-this";
  const request = async () =>
    json(
      { error: { message: "Rejected key " + secret + " with Bearer abc" } },
      { status: 400 },
    );
  const executor = new BailianGuiExecutor({ apiKey: secret, request });
  await assert.rejects(
    () => executor.run("x", { frame, act: async () => "ok" }),
    (error) => {
      assert.match(error.message, /Bailian GUI returned 400/);
      assert.match(error.message, /\[redacted\]/);
      assert(!error.message.includes(secret));
      return true;
    },
  );
  assert.throws(() => new BailianGuiExecutor({}), /API key/);
  assert.throws(
    () =>
      new BailianGuiExecutor({
        apiKey: "key",
        baseUrl: "https://user:pass@example.com/v1",
      }),
    /base URL/,
  );
  const plain = new BailianGuiExecutor({
    apiKey: "key",
    baseUrl: "https://example.com/v1/",
  });
  assert.equal(plain.endpoint, "https://example.com/v1/chat/completions");
});

test("BailianGuiExecutor handles auth, fallback exhaustion, and invalid responses", async () => {
  const unauthorized = new BailianGuiExecutor({
    apiKey: "key",
    request: async () => json({}, { status: 401 }),
  });
  await assert.rejects(
    () => unauthorized.run("x", { frame, act: async () => "ok" }),
    /API key/,
  );
  let attempts = 0;
  const exhausted = new BailianGuiExecutor({
    apiKey: "key",
    request: async () => {
      attempts++;
      return json({ error: "gone" }, { status: 404 });
    },
  });
  await assert.rejects(
    () => exhausted.run("x", { frame, act: async () => "ok" }),
    /returned 404/,
  );
  assert.equal(attempts, 2);
  const empty = new BailianGuiExecutor({
    apiKey: "key",
    request: async () => reply({ role: "assistant", content: "" }),
  });
  await assert.rejects(
    () => empty.run("x", { frame, act: async () => "ok" }),
    /No action/,
  );
  const missingFrame = new BailianGuiExecutor({
    apiKey: "key",
    request: async () => reply({ role: "assistant", content: "完成" }),
  });
  await assert.rejects(
    () =>
      missingFrame.run("x", {
        frame: async () => "",
        act: async () => "ok",
      }),
    /screen frame/,
  );
});

test("BailianGuiExecutor honors AbortSignal before, during, and after actions", async () => {
  const before = new AbortController();
  before.abort();
  let touched = false;
  const preAborted = new BailianGuiExecutor({
    apiKey: "key",
    request: async () => {
      touched = true;
      return reply({ role: "assistant", content: "完成" });
    },
  });
  await assert.rejects(
    () =>
      preAborted.run("x", {
        frame: async () => {
          touched = true;
          return "data:image/png;base64,A";
        },
        act: async () => "ok",
        signal: before.signal,
      }),
    (error) => {
      assert.equal(error.name, "AbortError");
      return true;
    },
  );
  assert.equal(touched, false);

  const during = new AbortController();
  const pending = new BailianGuiExecutor({
    apiKey: "key",
    request: (url, init) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener(
          "abort",
          () =>
            reject(
              Object.assign(Error("The operation was aborted."), {
                name: "AbortError",
              }),
            ),
          { once: true },
        );
      }),
  });
  const run = pending.run("x", {
    frame,
    act: async () => "ok",
    signal: during.signal,
  });
  setTimeout(() => during.abort(), 5);
  await assert.rejects(run, (error) => {
    assert.equal(error.name, "AbortError");
    return true;
  });

  const afterAct = new AbortController();
  let frameCalls = 0;
  const postAct = new BailianGuiExecutor({
    apiKey: "key",
    request: async () =>
      reply(toolCall({ action: "click", x: 1, y: 2 }, "call_1")),
  });
  await assert.rejects(
    () =>
      postAct.run("x", {
        frame: async () => {
          frameCalls++;
          return "data:image/png;base64,A";
        },
        act: async () => {
          afterAct.abort();
          return "ok";
        },
        signal: afterAct.signal,
      }),
    (error) => {
      assert.equal(error.name, "AbortError");
      return true;
    },
  );
  assert.equal(frameCalls, 1);
});

test("BailianGuiExecutor enforces maxSteps and never executes rejected actions", async () => {
  const looped = new BailianGuiExecutor({
    apiKey: "key",
    maxSteps: 1,
    request: async () => reply(toolCall({ action: "click", x: 1, y: 2 })),
  });
  let acted = 0;
  await assert.rejects(
    () =>
      looped.run("x", {
        frame,
        act: async () => {
          acted++;
          return "ok";
        },
      }),
    /Paused after 1 steps/,
  );
  assert.equal(acted, 1);

  const unsafe = new BailianGuiExecutor({
    apiKey: "key",
    request: async () =>
      reply(toolCall({ action: "launch_missile", x: 1, y: 2 })),
  });
  let unsafeActed = 0;
  await assert.rejects(
    () =>
      unsafe.run("x", {
        frame,
        act: async () => {
          unsafeActed++;
          return "ok";
        },
      }),
    /Unsupported action/,
  );
  assert.equal(unsafeActed, 0);
});
