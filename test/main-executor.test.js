const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { checkSteps } = require("../app/safety");
const { formatActionResult } = require("../app/action-result");
const { isStopCommand } = require("../app/decider");

const mainPath = path.join(__dirname, "..", "app", "main.js");

test("app/main.js has valid syntax", () => {
  const result = spawnSync(process.execPath, ["-c", mainPath], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("safety gate blocks blind close and formats actionable failure feedback", () => {
  const steps = [{ action: "press", text: "alt+f4" }];
  const gate = checkSteps(steps);
  assert.equal(gate.allowed, false);
  assert.equal(gate.code, "blind_close_blocked");
  const feedback = formatActionResult({
    ok: false,
    steps,
    error: gate.reason,
    foreground: { process: "chrome.exe", title: "Google Chrome" },
    windows: [
      { process: "chrome.exe", title: "Google Chrome" },
      { process: "notepad.exe", title: "notes.txt", minimized: true },
    ],
  });
  assert.match(
    feedback,
    /^FAILED: Blocked blind shortcut \(alt\+f4\)\. Use close_window/,
  );
  assert.match(feedback, /Foreground: chrome\.exe "Google Chrome"/);
  assert.match(feedback, /- chrome\.exe "Google Chrome"/);
  assert.equal(feedback.includes("notepad.exe"), false);
  assert.equal(
    checkSteps([{ action: "close_window", text: "browser" }]).allowed,
    true,
  );
});

test("semantic action contract formats list_windows and stale_target failures", () => {
  const listStep = [{ action: "list_windows" }];
  const listed = formatActionResult({
    ok: true,
    steps: listStep,
    foreground: { process: "code.exe", title: "main.js - Visual Studio Code" },
    windows: [
      { process: "code.exe", title: "main.js - Visual Studio Code" },
      { process: "msedge.exe", title: "Bing", maximized: true },
    ],
  });
  assert.match(
    listed,
    /^OK: list_windows\(\) \| Foreground: code\.exe "main\.js - Visual Studio Code"/,
  );
  assert.match(listed, /Windows:\n- code\.exe "main\.js - Visual Studio Code"/);
  assert.match(listed, /- msedge\.exe "Bing" \[maximized\]/);

  const staleSteps = [{ action: "click_element", element: 4 }];
  const stale = formatActionResult({
    ok: false,
    steps: staleSteps,
    error: "stale_target",
    foreground: { process: "notepad.exe", title: "notes.txt" },
    windows: [{ process: "notepad.exe", title: "notes.txt" }],
  });
  assert.match(
    stale,
    /^FAILED: stale_target \| Foreground: notepad\.exe "notes\.txt"/,
  );
  assert.match(stale, /- notepad\.exe "notes\.txt"/);
});

test("stop command detection integrates with the text command stop contract", () => {
  assert.equal(isStopCommand("停止"), true);
  assert.equal(isStopCommand("Stop"), true);
  assert.equal(isStopCommand("打开记事本"), false);
  const blocked = checkSteps([
    { action: "type", text: "rm -rf /" },
    { action: "set_text", element: 2, text: "shutdown /s" },
  ]);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.code, "dangerous_command");
});
