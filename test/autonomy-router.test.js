const { test } = require("node:test");
const assert = require("node:assert/strict");
const { routeUtterance, explainRoute } = require("../app/autonomy-router");
const { validate } = require("../app/commands");

const sendButton = { index: 3, name: "发送", role: "button", clickable: true };
const sendButtonEn = {
  index: 5,
  name: "Send",
  role: "button",
  clickable: true,
};
const searchBox = {
  index: 2,
  name: "搜索框",
  role: "edit",
  clickable: false,
  editable: true,
};

function elements(...list) {
  return { platform: "win32", cachedElements: list, foreground: null };
}

test("L0 click routes unambiguous zh and en click utterances to the exact element", () => {
  const ctx = elements(sendButton, searchBox);
  for (const input of [
    "点击发送",
    "点击发送按钮",
    "点一下发送吧",
    "帮我点击发送",
    "请点击一下那个发送按钮",
  ]) {
    const route = routeUtterance(input, ctx);
    assert.equal(route.kind, "l0_click", input);
    assert.deepEqual(
      {
        action: route.step.action,
        element: route.step.element,
        text: route.step.text,
      },
      { action: "click_element", element: 3, text: "发送" },
      input,
    );
    validate([route.step]);
  }
  const enCtx = elements(sendButtonEn, searchBox);
  for (const input of [
    "click send",
    "click the Send button",
    "please press send",
  ]) {
    const enRoute = routeUtterance(input, enCtx);
    assert.equal(enRoute.kind, "l0_click", input);
    assert.deepEqual(
      {
        action: enRoute.step.action,
        element: enRoute.step.element,
        text: enRoute.step.text,
      },
      { action: "click_element", element: 5, text: "Send" },
      input,
    );
    validate([enRoute.step]);
  }
});

test("L0 click uses tiered matching and rejects ambiguous or missing targets", () => {
  const ctx = elements(
    { index: 1, name: "发送邮件", role: "button", clickable: true },
    { index: 2, name: "发送", role: "button", clickable: true },
    searchBox,
  );
  const contains = routeUtterance("点击发送邮件", ctx);
  assert.equal(contains.kind, "l0_click");
  assert.deepEqual(
    { element: contains.step.element, text: contains.step.text },
    { element: 1, text: "发送邮件" },
  );

  const ambiguous = elements(
    { index: 1, name: "确定", role: "button", clickable: true },
    { index: 2, name: "确定", role: "button", clickable: true },
  );
  assert.deepEqual(routeUtterance("点击确定", ambiguous), { kind: "none" });
  const one = elements({
    index: 7,
    name: "确定",
    role: "button",
    clickable: true,
  });
  const route = routeUtterance("点击确定", one);
  assert.equal(route.kind, "l0_click");
  assert.equal(route.step.element, 7);
  validate([route.step]);

  for (const input of [
    "点击保存",
    "点击它",
    "点击这个按钮",
    "点按钮",
    "click it",
  ]) {
    assert.deepEqual(routeUtterance(input, ctx), { kind: "none" }, input);
  }
});

test("L0 click ignores disabled elements", () => {
  const ctx = elements({
    index: 4,
    name: "提交",
    role: "button",
    clickable: true,
    enabled: false,
  });
  assert.deepEqual(routeUtterance("点击提交", ctx), { kind: "none" });
});

test("L0 type routes 输入 to the single editable element and preserves literals", () => {
  const ctx = elements(sendButton, searchBox);
  const route = routeUtterance("输入 hello@x.com", ctx);
  assert.equal(route.kind, "l0_type");
  assert.deepEqual(
    {
      action: route.step.action,
      element: route.step.element,
      text: route.step.text,
    },
    { action: "set_text", element: 2, text: "hello@x.com" },
  );
  validate([route.step]);

  const zh = routeUtterance("帮我输入你好世界", ctx);
  assert.equal(zh.kind, "l0_type");
  assert.equal(zh.step.text, "你好世界");
  validate([zh.step]);

  const twoEdits = elements(searchBox, {
    index: 6,
    name: "备注",
    role: "edit",
    editable: true,
  });
  assert.deepEqual(routeUtterance("输入备注内容", twoEdits), { kind: "none" });
  const noEdits = elements(sendButton);
  assert.deepEqual(routeUtterance("输入你好", noEdits), { kind: "none" });
});

test("web_search routes to Bing when foreground is a browser or missing", () => {
  const browser = {
    platform: "win32",
    cachedElements: [],
    foreground: { process: "msedge.exe", title: "New Tab", hwnd: "9" },
  };
  const route = routeUtterance("搜索北京天气", browser);
  assert.equal(route.kind, "web_search");
  assert.equal(
    route.url,
    `https://www.bing.com/search?q=${encodeURIComponent("北京天气")}`,
  );
  assert.equal(
    routeUtterance("帮我搜索 nodejs streams", browser).url,
    `https://www.bing.com/search?q=${encodeURIComponent("nodejs streams")}`,
  );
  assert.deepEqual(
    routeUtterance("search for cute cats", browser).kind,
    "web_search",
  );
  assert.equal(
    routeUtterance("search cute cats", browser).url,
    `https://www.bing.com/search?q=${encodeURIComponent("cute cats")}`,
  );

  const noFg = { platform: "win32", cachedElements: [] };
  assert.equal(routeUtterance("搜索今天的新闻", noFg).kind, "web_search");

  const other = {
    platform: "win32",
    cachedElements: [],
    foreground: { process: "WeChat.exe", title: "聊天", hwnd: "3" },
  };
  assert.deepEqual(routeUtterance("搜索北京天气", other), { kind: "none" });
  assert.deepEqual(routeUtterance("搜索", browser), { kind: "none" });
});

test("navigate routes explicit http(s) URLs with trailing punctuation stripped", () => {
  for (const [input, url] of [
    ["打开 https://example.com", "https://example.com/"],
    [
      "navigate to https://example.com/docs?a=1.",
      "https://example.com/docs?a=1",
    ],
    ["https://www.wikipedia.org", "https://www.wikipedia.org/"],
  ]) {
    const route = routeUtterance(input, elements());
    assert.equal(route.kind, "navigate", input);
    assert.equal(route.url, url, input);
    validate([{ action: "navigate", text: route.url }]);
  }
  assert.deepEqual(routeUtterance("example dot com", elements()), {
    kind: "none",
  });
});

test("open_app routes short app names but rejects sentences and blocked apps", () => {
  const route = routeUtterance("打开微信", elements());
  assert.deepEqual(route, { kind: "open_app", text: "微信" });
  assert.equal(routeUtterance("open spotify", elements()).text, "spotify");
  const vsCode = routeUtterance("open visual studio code", elements());
  assert.deepEqual(vsCode, { kind: "open_app", text: "visual studio code" });
  validate([{ action: "open", text: vsCode.text }]);

  for (const input of [
    "打开 powershell",
    "打开 cmd",
    "打开 terminal",
    "打开淘宝官网",
    "打开网页",
    "打开它",
    "打开设置 并 修改语言",
    "打开文件然后打开图片",
    "open a and then b",
    "打开一个非常长的且含有多个词的并不是应用名的复杂句子",
  ]) {
    assert.deepEqual(
      routeUtterance(input, elements()),
      { kind: "none" },
      input,
    );
  }
});

test("destructive, compound and long utterances never route", () => {
  const ctx = elements(sendButton, searchBox);
  for (const input of [
    "点击删除按钮",
    "delete the file",
    "点击卸载",
    "卸载微信",
    "点击关机",
    "power off the pc",
    "点击付款按钮",
    "请支付订单",
    "发送给他人",
    "点击发送然后关闭窗口",
    "打开设置并删除",
    "全选然后删除",
    "click send and then close",
    "输入你好并且发送",
    `${"非常长的废话".repeat(10)}点击发送`,
    "",
    "   ",
  ]) {
    assert.deepEqual(routeUtterance(input, ctx), { kind: "none" }, input);
  }
});

test("unknown utterances fall through and click send is never blocked as destructive", () => {
  const ctx = elements(sendButton, sendButtonEn, searchBox);
  assert.notDeepEqual(routeUtterance("点击发送", ctx), { kind: "none" });
  assert.notDeepEqual(routeUtterance("click send", ctx), { kind: "none" });
  for (const input of [
    "帮我写一首诗",
    "总结一下这个页面",
    "今天天气怎么样",
    "what can you do",
  ]) {
    assert.deepEqual(routeUtterance(input, ctx), { kind: "none" }, input);
  }
});

test("wake word prefix is stripped before routing", () => {
  const ctx = elements(sendButtonEn, searchBox);
  const route = routeUtterance("hey opensky click send", ctx);
  assert.equal(route.kind, "l0_click");
  assert.equal(route.step.text, "Send");
  const zh = routeUtterance(
    "你好opensky点击发送",
    elements(sendButton, searchBox),
  );
  assert.equal(zh.kind, "l0_click");
  assert.equal(zh.step.text, "发送");
});

test("explainRoute returns short zh overlay strings", () => {
  const ctx = elements(sendButton, searchBox);
  assert.equal(
    explainRoute(routeUtterance("点击发送", ctx)),
    "L0 直击：点击 发送",
  );
  assert.equal(
    explainRoute(routeUtterance("输入你好", ctx)),
    "L0 直击：输入「你好」",
  );
  const browser = { platform: "win32", foreground: { process: "msedge.exe" } };
  assert.equal(
    explainRoute(routeUtterance("搜索天气", browser)),
    "L0 直击：联网搜索",
  );
  assert.equal(
    explainRoute(routeUtterance("打开微信", ctx)),
    "L0 直击：打开 微信",
  );
  assert.equal(
    explainRoute(routeUtterance("打开 https://example.com", ctx)),
    "L0 直击：打开网页",
  );
  assert.equal(explainRoute({ kind: "none" }), "未命中快速路径，交给模型");
});
