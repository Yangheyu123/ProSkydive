const test = require("node:test");
const assert = require("node:assert/strict");
const {
  chooseInputStrategy,
  typeIntoField,
  groundingFallback,
  formatHiddenComponentHint,
  splitUnicodeChunks,
} = require("../app/input-fallback");

const noDelay = async () => {};

function hasLoneSurrogate(text) {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

test("chooseInputStrategy prefers keyboard input for Electron, custom-drawn and browser processes", () => {
  for (const processName of [
    "WeChat.exe",
    "weixin.exe",
    "QQ.exe",
    "T3 Code.exe",
    "t3code.exe",
    "electron.exe",
    "chrome.exe",
    "msedge.exe",
  ]) {
    assert.equal(
      chooseInputStrategy({
        processName,
        controlType: "edit",
        hasValuePattern: true,
      }),
      "keyboard",
      processName,
    );
  }
  assert.equal(
    chooseInputStrategy({
      processName: "notepad.exe",
      controlType: "edit",
      hasValuePattern: true,
      isElectron: true,
    }),
    "keyboard",
  );
});

test("chooseInputStrategy keeps ValuePattern only for native edit controls", () => {
  assert.equal(
    chooseInputStrategy({
      processName: "notepad.exe",
      controlType: "edit",
      hasValuePattern: true,
    }),
    "value",
  );
  assert.equal(
    chooseInputStrategy({
      processName: "notepad.exe",
      controlType: "edit",
      hasValuePattern: false,
    }),
    "keyboard",
  );
  assert.equal(
    chooseInputStrategy({
      processName: "notepad.exe",
      controlType: "button",
      hasValuePattern: true,
    }),
    "keyboard",
  );
  assert.equal(
    chooseInputStrategy({
      processName: "notepad.exe",
      controlType: "document",
      hasValuePattern: true,
    }),
    "keyboard",
  );
  assert.equal(
    chooseInputStrategy({
      controlType: "edit",
      hasValuePattern: true,
    }),
    "value",
  );
});

test("typeIntoField uses ValuePattern for native edits and verifies the result", async () => {
  const calls = [];
  let value = "old";
  const result = await typeIntoField({
    text: "hello",
    processName: "notepad.exe",
    element: {
      role: "edit",
      patterns: ["value"],
      norm: { x: 100, y: 200, w: 300, h: 40 },
    },
    setValue: async (text) => {
      calls.push(["setValue", text]);
      value = text;
      return { ok: true };
    },
    readValue: async () => {
      calls.push(["readValue"]);
      return value;
    },
    clickElement: async () => calls.push(["click"]),
    pressKey: async () => calls.push(["press"]),
    typeText: async () => calls.push(["type"]),
    delay: noDelay,
  });
  assert.deepEqual(result, { ok: true, method: "value", verified: true });
  assert.deepEqual(calls, [["setValue", "hello"], ["readValue"]]);
});

test("typeIntoField falls back to keyboard when ValuePattern verification fails", async () => {
  const calls = [];
  let value = "stale";
  let selected = false;
  const result = await typeIntoField({
    text: "新消息 🚀",
    processName: "notepad.exe",
    element: {
      role: "edit",
      patterns: ["value"],
      norm: { x: 100, y: 200, w: 300, h: 40 },
    },
    setValue: async (text) => {
      calls.push(["setValue", text]);
      return { ok: true };
    },
    readValue: async () => {
      calls.push(["readValue", value]);
      return value;
    },
    clickElement: async (norm) => {
      calls.push(["click", norm]);
    },
    pressKey: async (chord) => {
      calls.push(["press", chord]);
      if (chord === "primary+a") selected = true;
    },
    typeText: async (chunk) => {
      calls.push(["type", chunk]);
      value = selected ? chunk : value + chunk;
      selected = false;
    },
    delay: noDelay,
  });
  assert.equal(result.ok, true);
  assert.equal(result.method, "keyboard");
  assert.equal(result.verified, true);
  assert.equal(value, "新消息 🚀");
  assert.deepEqual(calls[0], ["setValue", "新消息 🚀"]);
  assert.equal(calls[1][0], "readValue");
  assert.deepEqual(calls[2], ["click", { x: 100, y: 200, w: 300, h: 40 }]);
  assert.deepEqual(calls[3], ["press", "primary+a"]);
  assert.equal(
    calls
      .filter((call) => call[0] === "type")
      .map((call) => call[1])
      .join(""),
    "新消息 🚀",
  );
});

test("typeIntoField skips ValuePattern for Electron/custom-drawn fields even when exposed", async () => {
  const calls = [];
  let value = "";
  let selected = false;
  const result = await typeIntoField({
    text: "你好",
    processName: "WeChat.exe",
    element: {
      role: "edit",
      patterns: ["value"],
      norm: { x: 10, y: 20, w: 100, h: 30 },
    },
    setValue: async () => {
      calls.push("setValue");
      return { ok: true };
    },
    readValue: async () => value,
    clickElement: async () => calls.push("click"),
    pressKey: async () => {
      calls.push("press");
      selected = true;
    },
    typeText: async (chunk) => {
      calls.push("type");
      value = selected ? chunk : value + chunk;
      selected = false;
    },
    delay: noDelay,
  });
  assert.deepEqual(result, { ok: true, method: "keyboard", verified: true });
  assert.equal(calls.includes("setValue"), false);
  assert.equal(value, "你好");
});

test("typeIntoField falls back to keyboard when ValuePattern throws or returns failure", async () => {
  let value = "";
  let selected = false;
  const result = await typeIntoField({
    text: "abc",
    processName: "notepad.exe",
    element: {
      role: "edit",
      patterns: ["value"],
      norm: { x: 1, y: 2, w: 3, h: 4 },
    },
    setValue: async () => {
      throw new Error("value_unsupported");
    },
    readValue: async () => value,
    clickElement: async () => {},
    pressKey: async () => {
      selected = true;
    },
    typeText: async (chunk) => {
      value = selected ? chunk : value + chunk;
      selected = false;
    },
    delay: noDelay,
  });
  assert.deepEqual(result, { ok: true, method: "keyboard", verified: true });
  assert.equal(value, "abc");
});

test("typeIntoField never claims success when the field clearly did not receive text", async () => {
  const result = await typeIntoField({
    text: "expected",
    processName: "notepad.exe",
    element: {
      role: "edit",
      patterns: [],
      norm: { x: 1, y: 2, w: 3, h: 4 },
    },
    readValue: async () => "wrong",
    clickElement: async () => {},
    pressKey: async () => {},
    typeText: async () => {},
    delay: noDelay,
  });
  assert.equal(result.ok, false);
  assert.equal(result.method, "keyboard");
  assert.equal(result.verified, true);
  assert.equal(result.error, "verification_failed");
  assert.equal(result.observed, "wrong");
});

test("typeIntoField reports unverified success when readValue is unavailable", async () => {
  const result = await typeIntoField({
    text: "hello",
    processName: "notepad.exe",
    element: {
      role: "edit",
      patterns: ["value"],
      norm: { x: 1, y: 2, w: 3, h: 4 },
    },
    setValue: async () => ({ ok: true }),
    readValue: async () => null,
    delay: noDelay,
  });
  assert.deepEqual(result, { ok: true, method: "value", verified: false });
});

test("typeIntoField returns structured failure when click target is missing or fails", async () => {
  const noRect = await typeIntoField({
    text: "hello",
    processName: "WeChat.exe",
    element: { role: "edit", patterns: [] },
    clickElement: async () => {},
    typeText: async () => {},
    delay: noDelay,
  });
  assert.equal(noRect.ok, false);
  assert.equal(noRect.method, "keyboard");
  assert.equal(noRect.error, "no_target_rect");

  let typed = false;
  const clickFailed = await typeIntoField({
    text: "hello",
    processName: "WeChat.exe",
    element: {
      role: "edit",
      patterns: [],
      norm: { x: 1, y: 2, w: 3, h: 4 },
    },
    clickElement: async () => {
      throw new Error("click_failed");
    },
    typeText: async () => {
      typed = true;
    },
    delay: noDelay,
  });
  assert.equal(clickFailed.ok, false);
  assert.equal(clickFailed.error, "click_failed");
  assert.equal(typed, false);
});

test("splitUnicodeChunks keeps Unicode graphemes and surrogate pairs intact", () => {
  const text = "你好世界👨‍👩‍👧‍👦".repeat(12);
  const chunks = splitUnicodeChunks(text);
  assert.ok(chunks.length > 1);
  assert.equal(chunks.join(""), text);
  for (const chunk of chunks) {
    assert.equal(hasLoneSurrogate(chunk), false);
    assert.ok(chunk.length <= 40);
  }
  assert.ok(chunks.some((chunk) => chunk.includes("👨‍👩‍👧‍👦")));
  assert.deepEqual(splitUnicodeChunks("👨‍👩‍👧‍👦", 1), ["👨‍👩‍👧‍👦"]);
});

test("groundingFallback returns a unique UIA element match with its normalized point", () => {
  const elements = [
    {
      id: 1,
      role: "button",
      name: "发送",
      norm: { x: 800, y: 900, w: 100, h: 50 },
    },
    {
      id: 2,
      role: "button",
      name: "取消",
      norm: { x: 100, y: 900, w: 100, h: 50 },
    },
  ];
  const result = groundingFallback({
    targetText: "发送按钮",
    uiaElements: elements,
    ocrWords: [
      {
        text: "取消",
        confidence: 0.99,
        flags: 2,
        rect: { left: 10, top: 10, right: 20, bottom: 20 },
      },
    ],
    frameSize: { width: 1000, height: 1000 },
  });
  assert.equal(result.kind, "uia");
  assert.equal(result.element.id, 1);
  assert.deepEqual(result.point, { x: 850, y: 925 });

  const withShortcut = groundingFallback({
    targetText: "发送",
    uiaElements: [{ id: 3, role: "button", name: "发送(S)" }],
  });
  assert.equal(withShortcut.kind, "uia");
  assert.equal(withShortcut.element.id, 3);
  assert.equal("point" in withShortcut, false);
});

test("groundingFallback rejects ambiguous and generic targets", () => {
  const ambiguous = groundingFallback({
    targetText: "发送",
    uiaElements: [
      { id: 1, role: "button", name: "发送" },
      { id: 2, role: "button", name: "发送(S)" },
    ],
    ocrWords: [
      {
        text: "发送",
        confidence: 0.99,
        flags: 2,
        rect: { left: 100, top: 100, right: 200, bottom: 150 },
      },
    ],
    frameSize: { width: 1000, height: 1000 },
  });
  assert.deepEqual(ambiguous, { kind: "none" });
  for (const targetText of ["", "发", "按钮", "button", "it", "the icon"]) {
    assert.deepEqual(
      groundingFallback({
        targetText,
        uiaElements: [{ id: 1, role: "button", name: "发送" }],
      }),
      { kind: "none" },
      targetText,
    );
  }
});

test("groundingFallback uses unique OCR words when UIA has no match", () => {
  const result = groundingFallback({
    targetText: "发送",
    uiaElements: [{ id: 1, role: "button", name: "取消" }],
    ocrWords: [
      {
        text: "发送",
        confidence: 0.95,
        flags: 2,
        rect: { left: 100, top: 200, right: 200, bottom: 240 },
      },
    ],
    frameSize: { width: 1000, height: 1000 },
  });
  assert.deepEqual(result, { kind: "ocr", point: { x: 150, y: 220 } });

  const multiWord = groundingFallback({
    targetText: "send message",
    ocrWords: [
      {
        text: "Send",
        confidence: 0.9,
        flags: 0,
        rect: { left: 100, top: 100, right: 150, bottom: 130 },
      },
      {
        text: "Message",
        confidence: 0.9,
        flags: 2,
        rect: { left: 160, top: 100, right: 260, bottom: 130 },
      },
    ],
    frameSize: { width: 2000, height: 1000 },
  });
  assert.deepEqual(multiWord, { kind: "ocr", point: { x: 90, y: 115 } });
});

test("groundingFallback rejects ambiguous, low-confidence or unlocated OCR matches", () => {
  const rect = { left: 100, top: 100, right: 200, bottom: 150 };
  const frameSize = { width: 1000, height: 1000 };
  assert.deepEqual(
    groundingFallback({
      targetText: "发送",
      ocrWords: [
        { text: "发送", confidence: 0.95, flags: 2, rect },
        { text: "发送", confidence: 0.95, flags: 2, rect },
      ],
      frameSize,
    }),
    { kind: "none" },
  );
  assert.deepEqual(
    groundingFallback({
      targetText: "发送",
      ocrWords: [{ text: "发送", confidence: 0.5, flags: 2, rect }],
      frameSize,
    }),
    { kind: "none" },
  );
  assert.deepEqual(
    groundingFallback({
      targetText: "发送",
      ocrWords: [{ text: "发送", confidence: 0.95, flags: 2, rect }],
    }),
    { kind: "none" },
  );
});

test("formatHiddenComponentHint explains visual fallback for custom-drawn foregrounds", () => {
  for (const foreground of [
    { process: "WeChat.exe", title: "微信" },
    { processName: "weixin.exe" },
    { process: "QQ.exe" },
    { process: "T3 Code.exe" },
    { process: "electron.exe" },
    "wechat.exe",
  ]) {
    const hint = formatHiddenComponentHint(foreground);
    assert.match(hint, /坐标/);
    assert.match(hint, /OCR/);
    assert.match(hint, /视觉/);
    assert.match(hint, /不要声称无法操作/);
  }
  assert.equal(formatHiddenComponentHint({ process: "notepad.exe" }), "");
  assert.equal(formatHiddenComponentHint(null), "");
  assert.equal(formatHiddenComponentHint("chrome.exe"), "");
});
