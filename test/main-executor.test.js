const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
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

const mainSource = fs.readFileSync(mainPath, "utf8");

test("takeover errors are tagged so callers can distinguish user control", () => {
  assert.match(
    mainSource,
    /function takeoverError\(message\) \{\s*const error = Error\(message\);\s*error\.takeover = true;\s*return error;/,
  );
  assert.doesNotMatch(mainSource, /throw Error\("Cancelled"\)/);
  assert.doesNotMatch(mainSource, /throw Error\("Paused · You took control"\)/);
  assert.equal(
    (mainSource.match(/throw takeoverError\("Cancelled"\)/g) || []).length,
    3,
  );
  assert.match(
    mainSource,
    /throw takeoverError\("Paused · You took control"\)/,
  );
});

test("cancel sends TTS stop before clearing realtime audio gates", () => {
  assert.match(
    mainSource,
    /if \(realtimeAudioStarted \|\| realtimeAudioGating\)\s*ui\("tts", \{\s*phase: "stop",\s*turn: realtimeAudioTurn,?\s*\}\);/,
  );
  const cancelBody = mainSource.slice(
    mainSource.indexOf("function cancel()"),
    mainSource.indexOf("function stop("),
  );
  assert.ok(
    cancelBody.indexOf('phase: "stop"') <
      cancelBody.indexOf("clearRealtimeAudioGate()"),
  );
});

test("UIA warm tree is preloaded, throttled on foreground change, and preferred for snapshots", () => {
  assert.match(mainSource, /uia\.preload\?\.\(\)/);
  assert.match(mainSource, /const UIA_WARMUP_THROTTLE_MS = 1200;/);
  assert.match(mainSource, /let lastForegroundHwnd = null;/);
  assert.match(
    mainSource,
    /if \(fg\?\.hwnd && fg\.hwnd !== lastForegroundHwnd\) \{\s*lastForegroundHwnd = fg\.hwnd;\s*scheduleUiaWarmup\(fg\);/,
  );
  assert.match(mainSource, /async function readUiaSnapshot\(fg\) \{/);
  assert.match(
    mainSource,
    /const cached = await uia\.getCachedSnapshot\?\.\(fg\?\.hwnd\);/,
  );
  assert.match(mainSource, /if \(cached\) return cached;/);
  assert.match(mainSource, /maxNodes: 200/);
  assert.match(mainSource, /maxDepth: 14/);
  assert.match(mainSource, /processName: fg\?\.process/);
  assert.match(mainSource, /delay\(1200\)\.then\(\(\) => null\)/);
  assert.match(mainSource, /uia\.invalidateCache\?\.\(foreground\?\.hwnd\)/);
  assert.match(
    mainSource,
    /Promise\.resolve\(uia\.warmup\?\.\(hwnd, \{ processName \}\)\)/,
  );
});

test("cached UIA element command provides a zero-model direct click path", () => {
  assert.match(
    mainSource,
    /const snap = uia\.getCachedSnapshot\?\.\(fg\?\.hwnd\);/,
  );
  assert.match(
    mainSource,
    /directEl = uia\.matchElementCommand\?\.\(input, snap\) \|\| null;/,
  );
  assert.match(mainSource, /const result = await act\(\[directEl\], true\);/);
  assert.match(mainSource, /`已点击：\$\{directEl\.name\}`/);
});

test("UIPI elevated-window precheck only blocks when self elevation is known lower", () => {
  assert.match(
    mainSource,
    /validated\.some\(\(s\) => UIPI_INPUT_ACTIONS\.has\(s\.action\)\)/,
  );
  assert.match(mainSource, /if \(fg\?\.elevated\) \{/);
  assert.match(mainSource, /const selfElevated = isSelfElevated\(\);/);
  assert.match(mainSource, /if \(selfElevated === false\) \{/);
  assert.match(
    mainSource,
    /if \(selfElevated == null\)\s*status\("当前窗口为管理员权限（UIPI），可能需手动操作"\);/,
  );
});
