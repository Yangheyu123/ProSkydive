const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  isStopCommand,
  isAddressedToAgent,
  classifyIntent,
  detectStuck,
  verifyStepDone,
} = require("../app/decider");
const { matchElementCommand } = require("../app/win-uia");

test("isStopCommand recognizes precise stop phrases without catching long sentences", () => {
  for (const input of [
    "停",
    "停！",
    "停止",
    "停下",
    "停下来吧",
    "别动",
    "别动了",
    "取消",
    "算了",
    "算了吧",
    "急停",
    "Stop",
    "stop!",
    "Cancel that",
    "abort",
    "Never mind.",
    "nevermind",
    "please stop",
    "OpenSky, stop",
  ]) {
    assert.equal(isStopCommand(input), true, input);
  }
  for (const input of [
    "帮我搜一下停止运行的解决方法",
    "停止运行的程序怎么恢复",
    "请取消明天的会议",
    "取消订单",
    "stop the music",
    "cancel the meeting tomorrow",
    "关闭浏览器",
    "帮我查一下 abort 是什么意思",
    "",
  ]) {
    assert.equal(isStopCommand(input), false, input);
  }
});

test("isAddressedToAgent filters fillers, punctuation and echoes", () => {
  for (const input of [
    "嗯",
    "啊",
    "哦",
    "呃",
    "哈",
    "哈哈哈",
    "嗯嗯",
    "um",
    "uh",
    "hmm",
    "ummm",
    "...",
    "？！",
    "   ",
  ]) {
    const result = isAddressedToAgent(input);
    assert.equal(result.addressed, false, input);
    assert.equal(result.reason, "noise", input);
  }

  const exactEcho = isAddressedToAgent("已为你打开浏览器", {
    lastSpoken: "已为你打开浏览器",
  });
  assert.deepEqual(exactEcho, {
    addressed: false,
    reason: "echo",
    confidence: 0,
  });

  const closeEcho = isAddressedToAgent("已经打开浏览器了", {
    lastSpoken: "好的，已经打开浏览器了",
  });
  assert.equal(closeEcho.addressed, false);
  assert.equal(closeEcho.reason, "echo");

  for (const input of ["打开浏览器", "量子计算是什么", "停"]) {
    const result = isAddressedToAgent(input, { lastSpoken: "好的" });
    assert.equal(result.addressed, true, input);
    assert.equal(typeof result.confidence, "number", input);
    assert.ok(result.confidence > 0.5, input);
  }
});

test("classifyIntent splits ignore, stop, instant, task and chat", () => {
  assert.equal(classifyIntent("嗯嗯").intent, "ignore");
  assert.equal(
    classifyIntent("已为你打开浏览器", { lastSpoken: "已为你打开浏览器" })
      .intent,
    "ignore",
  );

  for (const input of ["停", "停止", "别动", "stop", "never mind", "算了"]) {
    const result = classifyIntent(input);
    assert.equal(result.intent, "stop", input);
    assert.equal(typeof result.reason, "string", input);
    assert.equal(typeof result.confidence, "number", input);
  }

  const longStopLike = classifyIntent("帮我搜一下停止运行的解决方法");
  assert.equal(longStopLike.intent, "task");

  let received;
  const withLocal = classifyIntent("向下滚动", {
    matchLocal(text, context) {
      received = { text, context };
      return { action: "scroll", dy: 600 };
    },
  });
  assert.equal(withLocal.intent, "instant");
  assert.deepEqual(withLocal.step, { action: "scroll", dy: 600 });
  assert.equal(received.text, "向下滚动");

  const noMatchLocal = classifyIntent("打开浏览器", {
    matchLocal: () => undefined,
  });
  assert.equal(noMatchLocal.intent, "task");

  const throwingLocal = classifyIntent("打开记事本", {
    matchLocal() {
      throw new Error("boom");
    },
  });
  assert.equal(throwingLocal.intent, "task");

  const builtInInstant = classifyIntent("向下滚动");
  assert.equal(builtInInstant.intent, "instant");
  assert.deepEqual(builtInInstant.step, { action: "scroll", dy: 600 });

  for (const input of [
    "帮我看一下屏幕上这个",
    "帮我搜一下明天天气",
    "打开浏览器",
    "点一下登录按钮",
    "写进记事本",
    "关掉浏览器",
    "切换到 VS Code",
    "查看当前屏幕内容",
    "截屏",
    "帮我看一下这个",
    "open the browser",
    "click the login button",
    "search for cat videos",
    "take a screenshot",
    "close notepad",
    "look at my screen",
  ]) {
    const result = classifyIntent(input);
    assert.equal(result.intent, "task", input);
    assert.equal(typeof result.reason, "string", input);
    assert.equal(typeof result.confidence, "number", input);
  }

  for (const input of [
    "量子计算是什么",
    "给我讲个笑话",
    "明天心情不好怎么办",
    "帮我想三个标题",
    "把这句话翻译成英文",
    "what is open source",
    "tell me a joke",
    "how are you",
    "今天天气不错",
  ]) {
    const result = classifyIntent(input);
    assert.equal(result.intent, "chat", input);
    assert.equal(typeof result.reason, "string", input);
    assert.equal(typeof result.confidence, "number", input);
  }

  const edgeTask = classifyIntent("帮我看一下这个");
  assert.equal(edgeTask.intent, "task");
  const edgeChat = classifyIntent("今天天气不错");
  assert.equal(edgeChat.intent, "chat");
  assert.ok(edgeChat.confidence < 0.85);
});

test("classifyIntent routes crisp UIA click commands through the L0 seam", () => {
  const snapshot = {
    ok: true,
    elements: [
      {
        id: 2,
        role: "button",
        name: "发送",
        enabled: true,
        patterns: ["invoke"],
      },
      {
        id: 3,
        role: "button",
        name: "Send",
        enabled: true,
        patterns: ["invoke"],
      },
    ],
  };
  const matchLocal = (text) => matchElementCommand(text, snapshot);

  const zh = classifyIntent("点击发送", { matchLocal });
  assert.equal(zh.intent, "instant");
  assert.deepEqual(zh.step, {
    action: "click_element",
    element: 2,
    name: "发送",
    role: "button",
  });

  const en = classifyIntent("click send", { matchLocal });
  assert.equal(en.intent, "instant");
  assert.deepEqual(en.step, {
    action: "click_element",
    element: 3,
    name: "Send",
    role: "button",
  });

  const ambiguous = classifyIntent("点击发送", {
    matchLocal: () =>
      matchElementCommand("点击发送", {
        ok: true,
        elements: [
          {
            id: 1,
            role: "button",
            name: "发送",
            enabled: true,
            patterns: ["invoke"],
          },
          {
            id: 2,
            role: "button",
            name: "发送",
            enabled: true,
            patterns: ["invoke"],
          },
        ],
      }),
  });
  assert.equal(
    ambiguous.intent,
    "task",
    "ambiguous hits must fall back to the LLM",
  );

  const noLocalMatch = classifyIntent("打开浏览器", { matchLocal });
  assert.equal(noLocalMatch.intent, "task");
});

test("detectStuck trips on repeated unchanged actions but allows changed repeats", () => {
  const click = { action: "click", x: 120, y: 340 };
  const stuck = detectStuck([
    { ...click, changed: false },
    { ...click, changed: false },
  ]);
  assert.equal(stuck.stuck, true);
  assert.equal(typeof stuck.reason, "string");
  assert.match(stuck.reason, /click/);

  const repeatedOpen = detectStuck([
    { action: "open", text: "browser", changed: false },
    { action: "open", text: "browser", changed: false },
  ]);
  assert.equal(repeatedOpen.stuck, true);

  const changingClicks = detectStuck([
    { ...click, changed: true },
    { ...click, changed: true },
  ]);
  assert.deepEqual(changingClicks, { stuck: false });

  const mixedChange = detectStuck([
    { ...click, changed: false },
    { ...click, changed: true },
  ]);
  assert.deepEqual(mixedChange, { stuck: false });

  const differentActions = detectStuck([
    { action: "click", x: 10, y: 20, changed: false },
    { action: "click", x: 30, y: 40, changed: false },
  ]);
  assert.deepEqual(differentActions, { stuck: false });

  const nestedResult = detectStuck([
    { signature: "press:enter", result: { changed: false } },
    { signature: "press:enter", result: { changed: false } },
  ]);
  assert.equal(nestedResult.stuck, true);

  const missingChanged = detectStuck([
    { action: "click", x: 1, y: 2 },
    { action: "click", x: 1, y: 2 },
  ]);
  assert.deepEqual(missingChanged, { stuck: false });

  const tooShort = detectStuck([
    { action: "click", x: 1, y: 2, changed: false },
  ]);
  assert.deepEqual(tooShort, { stuck: false });

  const windowThree = detectStuck(
    [
      { action: "click", x: 5, y: 5, changed: false },
      { action: "click", x: 5, y: 5, changed: false },
      { action: "click", x: 5, y: 5, changed: false },
    ],
    3,
  );
  assert.equal(windowThree.stuck, true);
});

test("verifyStepDone blocks stopping right after opening the browser", async () => {
  const openOnly = verifyStepDone({
    goal: "打开浏览器搜索量子计算",
    actions: [{ action: "open", text: "browser" }],
    foreground: "Google Chrome",
    summary: "Opened browser",
    changed: true,
  });
  assert.deepEqual(openOnly, {
    done: false,
    reason:
      "Browser was opened, but the search/navigation goal is not completed yet.",
  });

  const searchOnly = await verifyStepDone({
    goal: "搜索一下明天的天气",
    actions: [{ action: "open", text: "browser" }],
    foreground: "Microsoft Edge",
    changed: true,
  });
  assert.equal(searchOnly.done, false);
  assert.equal(
    searchOnly.reason,
    "Browser was opened, but the search/navigation goal is not completed yet.",
  );

  let judgeCalled = false;
  const skippedJudge = await verifyStepDone({
    goal: "打开浏览器搜索量子计算",
    actions: [{ action: "open", text: "browser" }],
    judge() {
      judgeCalled = true;
      return { done: true };
    },
  });
  assert.equal(skippedJudge.done, false);
  assert.equal(judgeCalled, false);

  const justOpen = await verifyStepDone({
    goal: "打开浏览器",
    actions: [{ action: "open", text: "browser" }],
    foreground: "Google Chrome",
    changed: true,
  });
  assert.equal(justOpen.done, true);

  const searched = await verifyStepDone({
    goal: "打开浏览器搜索量子计算",
    actions: [
      { action: "open", text: "browser" },
      { action: "type", text: "量子计算" },
      { action: "press", text: "enter" },
    ],
    foreground: "Google Chrome",
    changed: true,
  });
  assert.equal(searched.done, true);
});

test("verifyStepDone checks foreground for close goals", async () => {
  const stillOpen = await verifyStepDone({
    goal: "关闭记事本",
    actions: [{ action: "press", text: "alt+f4" }],
    foreground: { process: "notepad.exe", title: "Untitled - Notepad" },
    changed: true,
  });
  assert.equal(stillOpen.done, false);
  assert.match(stillOpen.reason, /Notepad/i);
  assert.match(stillOpen.reason, /foreground/i);

  const closed = await verifyStepDone({
    goal: "关闭记事本",
    actions: [{ action: "press", text: "alt+f4" }],
    foreground: { process: "explorer.exe", title: "Desktop" },
    changed: true,
  });
  assert.equal(closed.done, true);

  const browserStillOpen = await verifyStepDone({
    goal: "关掉浏览器",
    actions: [{ action: "press", text: "alt+f4" }],
    foreground: "Google Chrome",
    changed: true,
  });
  assert.equal(browserStillOpen.done, false);
});

test("verifyStepDone supports an async judge with timeout fallback", async () => {
  const rejected = await verifyStepDone({
    goal: "把这段文字写进记事本",
    actions: [
      { action: "open", text: "notes" },
      { action: "type", text: "hello" },
    ],
    foreground: "Notepad",
    summary: "Typed hello",
    changed: true,
    async judge() {
      return { done: false, reason: "Notepad does not contain hello yet." };
    },
  });
  assert.deepEqual(rejected, {
    done: false,
    reason: "Notepad does not contain hello yet.",
  });

  const confirmed = await verifyStepDone({
    goal: "把这段文字写进记事本",
    actions: [{ action: "type", text: "hello" }],
    async judge() {
      return true;
    },
  });
  assert.equal(confirmed.done, true);

  const syncJudge = verifyStepDone({
    goal: "打开记事本",
    actions: [{ action: "open", text: "notes" }],
    judge() {
      return false;
    },
  });
  assert.equal(syncJudge.done, false);

  const throwingJudge = await verifyStepDone({
    goal: "打开记事本",
    actions: [{ action: "open", text: "notes" }],
    async judge() {
      throw new Error("judge unavailable");
    },
  });
  assert.equal(throwingJudge.done, true);

  const started = Date.now();
  const timedOut = await verifyStepDone({
    goal: "打开记事本",
    actions: [{ action: "open", text: "notes" }],
    judgeTimeoutMs: 40,
    judge() {
      return new Promise(() => {});
    },
  });
  assert.equal(timedOut.done, true);
  assert.equal(timedOut.timedOut, true);
  assert.ok(Date.now() - started < 1000);
});
