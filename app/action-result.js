const DEFAULT_MAX_CHARS = 1600;
const MAX_WINDOWS = 8;
const MAX_SUMMARY_TEXT = 40;

const redactionPatterns = [
  [/\bBearer\s+[^\s"',;]+/gi, "Bearer [redacted]"],
  [/\bsk-[A-Za-z0-9_-]+/gi, "[redacted]"],
  [/\bAIza[0-9A-Za-z_-]+/g, "[redacted]"],
];

function redact(value) {
  let text = String(value ?? "");
  for (const [pattern, replacement] of redactionPatterns)
    text = text.replace(pattern, replacement);
  return text;
}

function oneLine(value) {
  return redact(value).replace(/\s+/g, " ").trim();
}

function multiline(value) {
  return redact(String(value ?? "").replace(/\r\n?/g, "\n")).trim();
}

function formatWindow(w) {
  if (typeof w === "string") return oneLine(w);
  if (!w || typeof w !== "object") return "";
  const process = oneLine(w.process || w.app || w.processName || "");
  const title = oneLine(w.title || w.name || "").replace(/"/g, "'");
  const flags = [];
  if (w.maximized) flags.push("[maximized]");
  if (w.minimized) flags.push("[minimized]");
  let out = process || "unknown";
  if (title) out += ` "${title}"`;
  if (flags.length) out += " " + flags.join(" ");
  return out;
}

function shortText(value, max = MAX_SUMMARY_TEXT) {
  const text = oneLine(value);
  if (text.length <= max) return text;
  return text.slice(0, Math.max(0, max - 1)) + "…";
}

function token(value) {
  const text = shortText(value, 60);
  if (!text) return "";
  return /^[\w./-]+$/.test(text) ? text : JSON.stringify(text);
}

function elementLabel(element) {
  const text = oneLine(element);
  if (!text) return "";
  return text.startsWith("#") ? text : "#" + text;
}

function summarizeStep(step) {
  if (typeof step === "string") return shortText(step, 60);
  if (!step || typeof step !== "object") return "";
  const action = token(step.action || step.name || "action") || "action";
  const element = step.element ?? step.index ?? step.id;
  const text = step.text ?? step.value ?? step.app ?? step.target;
  const hasElement =
    element !== undefined && element !== null && element !== "";
  if (hasElement || /^(?:click_element|set_text)$/.test(action)) {
    const label = hasElement ? elementLabel(element) : "";
    if (action === "set_text" || /set_text/.test(action)) {
      const args = [];
      if (label) args.push(label);
      if (text !== undefined) args.push(JSON.stringify(shortText(text)));
      return `${action}(${args.join(", ")})`;
    }
    return label ? `${action}(${label})` : `${action}()`;
  }
  if (/^(?:list_windows)$/.test(action)) return `${action}()`;
  if (
    /^(?:open|focus_window|maximize_window|minimize_window|close_window|press)$/.test(
      action,
    )
  ) {
    const arg = text === undefined ? "" : token(text);
    return arg ? `${action}(${arg})` : `${action}()`;
  }
  if (/^(?:type|label)$/.test(action)) {
    const arg = text === undefined ? "" : `"${shortText(text)}"`;
    return arg ? `${action}(${arg})` : `${action}()`;
  }
  if (action === "scroll") {
    const dy = step.dy ?? step.amount;
    return dy === undefined ? `${action}()` : `${action}(${dy})`;
  }
  if (action === "wait" || action === "record") {
    const seconds = step.seconds;
    return seconds === undefined ? `${action}()` : `${action}(${seconds})`;
  }
  if (step.x !== undefined && step.y !== undefined)
    return `${action}(${step.x},${step.y})`;
  if (text !== undefined) {
    const arg = token(text);
    return arg ? `${action}(${arg})` : `${action}()`;
  }
  return `${action}()`;
}

function summarizeSteps(steps) {
  if (!steps) return "";
  const list = Array.isArray(steps) ? steps : [steps];
  return list.map(summarizeStep).filter(Boolean).join(", ");
}

function truncate(text, maxChars) {
  if (!Number.isFinite(maxChars) || maxChars <= 0) return text;
  const limit = Math.floor(maxChars);
  if (text.length <= limit) return text;
  if (limit <= 1) return text.slice(0, Math.max(0, limit));
  return text.slice(0, limit - 1) + "…";
}

function foregroundText(foreground) {
  if (foreground === undefined || foreground === null || foreground === "")
    return "unknown";
  if (typeof foreground === "object")
    return formatWindow(foreground) || "unknown";
  return oneLine(foreground) || "unknown";
}

function windowsBlock(windows) {
  if (!Array.isArray(windows)) return "";
  const lines = [];
  for (const win of windows) {
    if (lines.length >= MAX_WINDOWS) break;
    if (win === undefined || win === null) continue;
    if (typeof win === "object") {
      if (win.visible === false || win.minimized) continue;
      if (
        !win.process &&
        !win.app &&
        !win.processName &&
        !win.title &&
        !win.name
      )
        continue;
    }
    const formatted = formatWindow(win);
    if (formatted) lines.push("- " + formatted);
  }
  if (!lines.length) return "";
  return "Windows:\n" + lines.join("\n");
}

function formatActionResult(payload = {}, options = {}) {
  const opts = typeof options === "number" ? { maxChars: options } : options;
  const data = payload && typeof payload === "object" ? payload : {};
  const ok = data.ok === undefined ? !data.error : Boolean(data.ok);
  const summary = summarizeSteps(data.steps) || "done";
  const error = oneLine(data.error) || "Action failed";
  const note = oneLine(data.note);
  const foreground = foregroundText(data.foreground);

  let firstLine = ok
    ? `OK: ${summary} | Foreground: ${foreground}`
    : `FAILED: ${error} | Foreground: ${foreground}`;
  if (note) firstLine += ` | ${note}`;
  if (data.changed === false) firstLine += " [screen unchanged]";

  const blocks = [firstLine];
  const windows = windowsBlock(data.windows);
  if (windows) blocks.push(windows);

  if (typeof data.elementsText === "string" && data.elementsText.trim()) {
    const elements = multiline(data.elementsText);
    if (elements) blocks.push("Interactive elements:\n" + elements);
  }

  const rawMax = opts.maxChars ?? data.maxChars ?? DEFAULT_MAX_CHARS;
  const maxChars =
    Number.isFinite(Number(rawMax)) && Number(rawMax) > 0
      ? Number(rawMax)
      : DEFAULT_MAX_CHARS;
  return truncate(redact(blocks.join("\n")), maxChars);
}

function precisionPrompt(options = {}) {
  const language = options?.language === "en" ? "en" : "zh";
  const hasUia = Boolean(options?.hasUia);
  if (language === "en") {
    const lines = [
      "Precision control rules:",
      '1. Prefer semantic window actions: focus_window, maximize_window, minimize_window, close_window(text="<app name>"), and list_windows.',
      '2. NEVER close windows by blindly sending alt+f4 or cmd+q with press. To close a browser, always use close_window with "browser" or "chrome".',
    ];
    if (hasUia) {
      lines.push(
        '3. When the observation provides Interactive elements (#1, #2, ...), prefer click_element(element=N) and set_text(element=N, text="...") to control widgets directly; fall back to 0–1000 coordinates only when the target is not in the element list (e.g. canvas or image areas).',
      );
    } else {
      lines.push(
        "3. Use 0–1000 coordinates for pointing when no interactive element list is available.",
      );
    }
    lines.push(
      "4. After every action, read the returned Foreground and status feedback, confirm the target took effect, and only then continue or finish the task.",
    );
    return lines.join("\n");
  }
  const lines = [
    "精准操控规则：",
    '1. 窗口管理优先使用语义动作：focus_window、maximize_window、minimize_window、close_window(text="目标应用名")、list_windows。',
    '2. 严禁通过 press 盲发 alt+f4 或 cmd+q 关闭窗口；关闭浏览器必须使用 close_window，并指定 "browser" 或 "chrome"。',
  ];
  if (hasUia) {
    lines.push(
      '3. 当观测结果中提供 Interactive elements (#1, #2, ...) 时，优先使用 click_element(element=N) 和 set_text(element=N, text="...") 直接精准操控控件；仅在目标不在控件列表中（如画布/图片区域）时回退 0–1000 坐标。',
    );
  } else {
    lines.push("3. 当前无控件列表，点击与输入使用 0–1000 坐标定位。");
  }
  lines.push(
    "4. 每次动作后必须阅读返回的 Foreground 和状态反馈，确认目标生效后再执行下一步或结束任务。",
  );
  return lines.join("\n");
}

module.exports = {
  formatWindow,
  formatActionResult,
  precisionPrompt,
  summarizeSteps,
};
