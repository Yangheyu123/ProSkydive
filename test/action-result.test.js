const test = require("node:test");
const assert = require("node:assert/strict");
const {
  formatWindow,
  formatActionResult,
  precisionPrompt,
  summarizeSteps,
} = require("../app/action-result");

test("formatWindow renders compact single-line window labels", () => {
  assert.equal(
    formatWindow({
      process: "chrome.exe",
      title: "GitHub - Google Chrome",
      maximized: true,
      minimized: false,
      hwnd: 12345,
    }),
    'chrome.exe "GitHub - Google Chrome" [maximized]',
  );
  assert.equal(
    formatWindow({
      process: "notepad.exe",
      title: "notes.txt",
      maximized: false,
      minimized: true,
    }),
    'notepad.exe "notes.txt" [minimized]',
  );
});

test("formatActionResult reports success with foreground and note", () => {
  const out = formatActionResult({
    ok: true,
    steps: [
      { action: "open", text: "browser" },
      { action: "click_element", element: 3 },
    ],
    note: "Screenshot copied",
    foreground: {
      process: "chrome.exe",
      title: "GitHub - Google Chrome",
      maximized: true,
    },
  });
  assert.match(
    out,
    /^OK: open\(browser\), click_element\(#3\) \| Foreground: chrome\.exe "GitHub - Google Chrome" \[maximized\]/,
  );
  assert.match(out, /Screenshot copied/);
  assert.equal(out.includes("[screen unchanged]"), false);
});

test("formatActionResult marks unchanged screens", () => {
  const out = formatActionResult({
    ok: true,
    steps: [{ action: "scroll", dy: 300 }],
    foreground: { process: "explorer.exe", title: "Downloads" },
    changed: false,
  });
  assert.match(
    out,
    /^OK: scroll\(300\) \| Foreground: explorer\.exe "Downloads"/,
  );
  assert.ok(out.includes("[screen unchanged]"));
});

test("formatActionResult reports failures without pretending success", () => {
  const out = formatActionResult({
    ok: false,
    steps: [{ action: "press", text: "alt+f4" }],
    error: "Blocked: window close requires confirmation",
    foreground: { process: "code.exe", title: "main.js - Visual Studio Code" },
  });
  assert.match(
    out,
    /^FAILED: Blocked: window close requires confirmation \| Foreground: code\.exe "main\.js - Visual Studio Code"/,
  );
  assert.equal(out.startsWith("OK:"), false);
});

test("formatActionResult lists at most 8 visible windows", () => {
  const windows = Array.from({ length: 10 }, (_, i) => ({
    process: `app${i}.exe`,
    title: `Window ${i}`,
    minimized: i === 1,
  }));
  const out = formatActionResult({
    ok: true,
    steps: [{ action: "list_windows" }],
    foreground: { process: "app0.exe", title: "Window 0" },
    windows,
  });
  assert.ok(out.includes("Windows:\n"));
  assert.equal(out.includes("app1.exe"), false);
  assert.equal((out.match(/^- /gm) || []).length, 8);
  assert.ok(out.includes('app0.exe "Window 0"'));
});

test("formatActionResult includes UIA elements and enforces maxChars", () => {
  const elementsText = Array.from(
    { length: 200 },
    (_, i) => `#${i + 1} Button "Element ${i + 1}"`,
  ).join("\n");
  const out = formatActionResult({
    ok: true,
    steps: [{ action: "click_element", element: 1 }],
    foreground: { process: "chrome.exe", title: "Example" },
    elementsText,
  });
  assert.ok(out.includes("Interactive elements:\n"));
  assert.ok(out.includes('#1 Button "Element 1"'));
  assert.ok(out.length <= 1600);

  const small = formatActionResult(
    {
      ok: true,
      steps: [{ action: "click_element", element: 1 }],
      foreground: { process: "chrome.exe", title: "Example" },
      elementsText,
    },
    { maxChars: 160 },
  );
  assert.ok(small.length <= 160);
});

test("formatActionResult redacts API keys and bearer tokens everywhere", () => {
  const secrets = [
    "sk-proj-secret123456789",
    "AIzaSyDummyKey123456789",
    "Bearer super-secret-token",
  ];
  const out = formatActionResult({
    ok: false,
    steps: [{ action: "type", text: secrets[0] }],
    error: `Rejected ${secrets[0]} ${secrets[1]} ${secrets[2]}`,
    note: secrets[1],
    foreground: { process: "chrome.exe", title: secrets[0] },
    windows: [
      { process: "chrome.exe", title: secrets[1] },
      { process: "code.exe", title: secrets[2] },
    ],
    elementsText: `#1 Text "${secrets[0]} ${secrets[1]}"\n#2 Link ${secrets[2]}`,
  });
  assert.equal(out.includes("sk-proj-secret123456789"), false);
  assert.equal(out.includes("AIzaSyDummyKey123456789"), false);
  assert.equal(out.includes("super-secret-token"), false);
  assert.ok(out.includes("[redacted]"));
});

test("precisionPrompt covers zh/en rules and hasUia switching", () => {
  const zh = precisionPrompt({ language: "zh", hasUia: true });
  for (const phrase of [
    "focus_window",
    "maximize_window",
    "minimize_window",
    "close_window",
    "list_windows",
    "alt+f4",
    "cmd+q",
    '"browser"',
    '"chrome"',
    "Interactive elements",
    "click_element(element=N)",
    'set_text(element=N, text="...")',
    "0–1000",
    "Foreground",
  ])
    assert.ok(zh.includes(phrase), `zh prompt missing ${phrase}`);

  const zhNoUia = precisionPrompt({ language: "zh", hasUia: false });
  assert.equal(zhNoUia.includes("click_element"), false);
  assert.equal(zhNoUia.includes("set_text"), false);
  assert.ok(zhNoUia.includes("close_window"));
  assert.ok(zhNoUia.includes("0–1000"));

  const en = precisionPrompt({ language: "en", hasUia: true });
  for (const phrase of [
    "focus_window",
    "maximize_window",
    "minimize_window",
    "close_window",
    "list_windows",
    "alt+f4",
    "cmd+q",
    '"browser"',
    '"chrome"',
    "Interactive elements",
    "click_element(element=N)",
    'set_text(element=N, text="...")',
    "0–1000",
    "Foreground",
  ])
    assert.ok(en.includes(phrase), `en prompt missing ${phrase}`);
  assert.equal(/[\u4e00-\u9fff]/.test(en), false);

  const enNoUia = precisionPrompt({ language: "en", hasUia: false });
  assert.equal(enNoUia.includes("click_element"), false);
  assert.ok(enNoUia.includes("Foreground"));
});

test("summarizeSteps produces compact step logs", () => {
  assert.equal(
    summarizeSteps([
      { action: "open", text: "browser" },
      { action: "click_element", element: 3 },
    ]),
    "open(browser), click_element(#3)",
  );
  assert.equal(
    summarizeSteps([
      { action: "set_text", element: 2, text: "hello world" },
      { action: "close_window", text: "chrome" },
      { action: "list_windows" },
    ]),
    'set_text(#2, "hello world"), close_window(chrome), list_windows()',
  );
  assert.equal(summarizeSteps([]), "");
  assert.equal(summarizeSteps(null), "");
});
