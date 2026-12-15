const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const {
  local,
  validate,
  normalizeShortcut,
  normalizeSteps,
} = require("../app/commands");
const { matchLabel, closeLabelWorker, LabelPool } = require("../app/pointing");

test("Chinese zero-token commands cover scroll, open, tabs and editing", () => {
  for (const [input, expected] of [
    ["向下滚动", { action: "scroll", dy: 600 }],
    ["往下滚", { action: "scroll", dy: 600 }],
    ["下滑", { action: "scroll", dy: 600 }],
    ["向上滚动", { action: "scroll", dy: -600 }],
    ["往上滚", { action: "scroll", dy: -600 }],
    ["上滑", { action: "scroll", dy: -600 }],
    ["打开计算器", { action: "open", text: "calculator" }],
    ["打开浏览器", { action: "open", text: "browser" }],
    ["打开记事本", { action: "open", text: "notes" }],
    ["打开文件", { action: "open", text: "files" }],
    ["打开下载", { action: "open", text: "downloads" }],
    ["打开设置", { action: "open", text: "settings" }],
    ["打开图片", { action: "open", text: "pictures" }],
    ["打开音乐", { action: "open", text: "music" }],
  ]) {
    const step = local(input, "zh");
    assert.deepEqual(step, expected, input);
    validate([step]);
  }
  for (const [input, text] of [
    ["新标签页", "primary+t"],
    ["新建标签页", "primary+t"],
    ["关闭标签页", "primary+w"],
    ["下一个标签页", "ctrl+tab"],
    ["上一个标签页", "ctrl+shift+tab"],
    ["恢复标签页", "primary+shift+t"],
    ["刷新页面", "primary+r"],
    ["复制", "primary+c"],
    ["粘贴", "primary+v"],
    ["全选", "primary+a"],
    ["撤销", "primary+z"],
    ["重做", "primary+shift+z"],
    ["查找", "primary+f"],
    ["保存", "primary+s"],
    ["放大", "primary+="],
    ["缩小", "primary+-"],
  ]) {
    const step = local(input, "zh");
    assert.deepEqual(step, { action: "press", text }, input);
    validate([step]);
  }
  assert.deepEqual(local("后退", "zh", "win32"), {
    action: "press",
    text: "alt+left",
  });
  assert.deepEqual(local("前进", "zh", "darwin"), {
    action: "press",
    text: "primary+]",
  });
  assert.deepEqual(local("回到顶部", "zh", "win32"), {
    action: "press",
    text: "ctrl+home",
  });
  assert.deepEqual(local("滚到底部", "zh", "darwin"), {
    action: "press",
    text: "primary+down",
  });
  assert.deepEqual(local("截图", "zh"), {
    action: "copy_region",
    x: 0,
    y: 0,
    w: 1000,
    h: 1000,
  });
  assert.deepEqual(local("点击", "zh"), { action: "click" });
  assert.deepEqual(local("双击", "zh"), { action: "double_click" });
  assert.deepEqual(local("右键", "zh"), { action: "right_click" });
  for (const [input, mac, other] of [
    ["关闭浏览器", "primary+q", "alt+f4"],
    ["關閉瀏覽器", "primary+q", "alt+f4"],
    ["关掉浏览器", "primary+q", "alt+f4"],
    ["关闭窗口", "primary+w", "alt+f4"],
    ["关闭当前窗口", "primary+w", "alt+f4"],
    ["最小化窗口", "primary+m", "meta+down"],
    ["切换窗口", "primary+tab", "alt+tab"],
  ]) {
    for (const platform of ["darwin", "win32", "linux"]) {
      const step = local(input, "zh", platform);
      assert.deepEqual(
        step,
        { action: "press", text: platform === "darwin" ? mac : other },
        input,
      );
      validate([step]);
    }
  }
  assert.deepEqual(local("请帮我关闭浏览器吧", "zh", "win32"), {
    action: "press",
    text: "alt+f4",
  });
});

test("Chinese polite prefixes and suffixes are stripped without touching literals", () => {
  for (const [input, expected] of [
    ["请打开计算器", { action: "open", text: "calculator" }],
    ["帮我打开浏览器吧", { action: "open", text: "browser" }],
    ["麻烦打开记事本一下", { action: "open", text: "notes" }],
    ["可以打开设置吗", { action: "open", text: "settings" }],
    ["能不能帮我打开音乐吧", { action: "open", text: "music" }],
    ["请复制一下", { action: "press", text: "primary+c" }],
    ["帮我向下滚动吧", { action: "scroll", dy: 600 }],
    [
      "麻烦回到顶部一下",
      {
        action: "press",
        text: process.platform === "darwin" ? "primary+up" : "ctrl+home",
      },
    ],
    ["请帮我截图吧。", { action: "copy_region", x: 0, y: 0, w: 1000, h: 1000 }],
  ]) {
    const step = local(input, "zh");
    assert.deepEqual(step, expected, input);
    validate([step]);
  }
  assert.deepEqual(local("type 请复制一下", "zh"), {
    action: "type",
    text: "请复制一下",
  });
  assert.deepEqual(local("label 打开计算器吧", "zh"), {
    action: "label",
    text: "打开计算器吧",
    x: 500,
    y: 400,
  });
});

test("Chinese fast path never intercepts destructive or partial requests", () => {
  for (const input of [
    "删除文件",
    "请删除文件",
    "删除吧",
    "发送消息",
    "提交订单",
    "支付",
    "清空回收站",
    "复制并发送",
    "全选并删除",
    "打开设置并删除",
    "点击删除",
    "打开文件然后删除",
    "向下滚动并点击",
    "关闭浏览器并删除",
  ])
    assert.equal(local(input, "zh"), undefined, input);
});

class FakeWorker extends EventEmitter {
  constructor() {
    super();
    this.sent = [];
    this.terminated = false;
  }
  postMessage(message) {
    this.sent.push(message);
  }
  terminate() {
    this.terminated = true;
    return Promise.resolve();
  }
  ref() {}
  unref() {}
}

const buttonWord = {
  text: "Button",
  confidence: 0.99,
  flags: 2,
  rect: { left: 0, top: 0, right: 100, bottom: 100 },
};

test("pointing reuses one OCR worker and isolates timed-out replies by request id", async () => {
  assert.equal(typeof closeLabelWorker, "function");
  const workers = [];
  const pool = new LabelPool({
    spawn: () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    },
    decode: () => ({ width: 100, height: 100, data: new Uint8Array(4) }),
    timeout: 25,
    idleMs: 5000,
  });
  try {
    const first = pool.read("frame-1", "Button");
    assert.equal(workers.length, 1);
    const firstId = workers[0].sent[0].id;
    assert.equal(await first, null);
    workers[0].emit("message", {
      id: firstId,
      words: [buttonWord],
    });

    const second = pool.read("frame-2", "Button");
    assert.equal(workers.length, 1);
    const secondMessage = workers[0].sent.at(-1);
    assert.notEqual(secondMessage.id, firstId);
    workers[0].emit("message", { id: firstId, words: [buttonWord] });
    workers[0].emit("message", {
      id: secondMessage.id,
      words: [buttonWord],
    });
    assert.deepEqual(await second, { x: 500, y: 500 });
    const point = matchLabel([buttonWord], "Button", 100, 100);
    assert.deepEqual(point, { x: 500, y: 500 });
  } finally {
    await pool.close();
  }
});

test("pointing recreates a crashed worker and releases an idle one", async () => {
  const workers = [];
  const pool = new LabelPool({
    spawn: () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    },
    decode: () => ({ width: 100, height: 100, data: new Uint8Array(4) }),
    timeout: 500,
    idleMs: 20,
  });
  try {
    const crashed = pool.read("frame-1", "Button");
    workers[0].emit("error", Error("worker crashed"));
    assert.equal(await crashed, null);
    assert.equal(workers[0].terminated, true);

    const next = pool.read("frame-2", "Button");
    assert.equal(workers.length, 2);
    const message = workers[1].sent.at(-1);
    workers[1].emit("message", { id: message.id, words: [buttonWord] });
    assert.deepEqual(await next, { x: 500, y: 500 });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(workers[1].terminated, true);

    pool.read("frame-3", "Button");
    assert.equal(workers.length, 3);
  } finally {
    await pool.close();
  }
});

test("normalizeShortcut maps common model key aliases and trailing plus", () => {
  const cases = [
    ["Win+Up", "meta+up"],
    ["Windows + ArrowUp", "meta+up"],
    ["super+down", "meta+down"],
    ["Command+L", "primary+l"],
    ["cmd+t", "primary+t"],
    ["Control+Shift+T", "ctrl+shift+t"],
    ["Option+Left", "alt+left"],
    ["Return", "enter"],
    ["Esc", "escape"],
    ["Del", "delete"],
    ["Spacebar", "space"],
    ["Page_Down", "pagedown"],
    ["Ctrl++", "ctrl+="],
    ["primary + +", "primary+="],
    ["+", "="],
    ["F11", "f11"],
  ];
  for (const [input, expected] of cases) {
    assert.equal(normalizeShortcut(input), expected, input);
  }
  assert.deepEqual(normalizeSteps({ action: "press", text: "Win + ArrowUp" }), [
    { action: "press", text: "meta+up" },
  ]);
});

test("Chinese maximize and fullscreen zero-token shortcuts work per platform", () => {
  assert.deepEqual(local("最大化窗口", "zh", "win32"), {
    action: "press",
    text: "meta+up",
  });
  assert.deepEqual(local("全屏显示", "zh", "win32"), {
    action: "press",
    text: "f11",
  });
  assert.deepEqual(local("最大化窗口", "zh", "darwin"), {
    action: "press",
    text: "ctrl+meta+f",
  });
});
