const { quickCommand } = require("./languages");
const { shortcut } = require("./shortcuts");
const folders = ["desktop", "downloads", "documents", "pictures", "videos"];
const programs = {
  calendar: ["Calendar", "outlookcal:"],
  mail: ["Mail", "mailto:"],
  calculator: ["Calculator", "calc.exe"],
  notes: ["Notes", "notepad.exe"],
  files: ["Finder", "explorer.exe"],
  browser: ["Safari", "https://www.bing.com"],
  settings: ["System Settings", "ms-settings:"],
  music: ["Music", "spotify:"],
  camera: ["Photo Booth", "microsoft.windows.camera:"],
  spotify: ["Spotify", "spotify:"],
  chrome: ["Google Chrome", "chrome.exe"],
  edge: ["Microsoft Edge", "msedge.exe"],
  wechat: ["WeChat", "WeChat.exe"],
  qq: ["QQ", "QQ.exe"],
  vscode: ["Visual Studio Code", "Code.exe"],
  feishu: ["Feishu", "Feishu.exe"],
  dingtalk: ["DingTalk", "DingtalkLauncher.exe"],
  cloudmusic: ["NeteaseMusic", "cloudmusic.exe"],
  wps: ["WPS Office", "wps.exe"],
  slack: ["Slack", "slack:"],
  textedit: ["TextEdit", "notepad.exe"],
  notepad: ["TextEdit", "notepad.exe"],
};
const appNames = [...Object.keys(programs), ...folders];
const dangerousAppChars = /[;&|`$<>\\/\r\n]/;
const blockedApps = new Set([
  "cmd",
  "cmd.exe",
  "powershell",
  "powershell.exe",
  "pwsh",
  "terminal",
  "wt",
  "wt.exe",
  "windows terminal",
  "bash",
  "sh",
  "wsl",
  "regedit",
  "diskpart",
  "format",
  "shutdown",
  "taskkill",
  "wscript",
  "cscript",
  "mshta",
  "rundll32",
]);

const zhPrefix =
  /^(?:(?:能不能帮我|可不可以帮我|可以帮我|请帮我一下|请帮我|麻烦帮我|麻烦你|请你|帮我一下|帮我|帮忙|能帮我|能不能|可不可以|可以|麻烦|请|给我|我想要|我想|我要)\s*)+/u;
const zhSuffix =
  /(?:[，,]?\s*(?:可以吗|好吗|行吗|谢谢你|一下|谢谢|吧|吗|呢|啊|呀|哦|嘛))+$/u;

function spoken(input) {
  let text = input
    .trim()
    .toLowerCase()
    .replace(/[.!?。！？]+$/u, "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^(?:hey,? )?open ?sky,? /, "")
    .replace(/^(?:can you |could you )/, "")
    .replace(/^please,? /, "")
    .replace(/,? please$/, "");
  for (;;) {
    const next = text.replace(zhPrefix, "").replace(zhSuffix, "").trim();
    if (next === text) return text;
    text = next;
  }
}
function local(input, language, platform = process.platform) {
  const literal = /^(type|label) ([\s\S]+)$/i.exec(input.trim());
  if (literal)
    return {
      action: literal[1].toLowerCase(),
      text: literal[2],
      ...(/^label$/i.test(literal[1]) ? { x: 500, y: 400 } : {}),
    };
  const text = spoken(input);
  const open = /^open (?:(?:my|the) )?([a-z]+)( folder)?$/.exec(text);
  if (
    open &&
    (folders.includes(open[1]) ||
      (!open[2] && Object.hasOwn(programs, open[1])))
  )
    return { action: "open", text: open[1] };
  const step = shortcut(text, platform);
  if (step) return step;
  // Keep punctuation keys (press primary+.) intact.
  const key =
    /^press ((?:(?:primary|ctrl|alt|shift|meta)\s*\+\s*){0,4}(?:[a-z0-9,./=-]|space|enter|tab|escape|backspace|delete|home|end|left|right|up|down|pageup|pagedown))$/i;
  const chord = key.exec(input.trim()) || key.exec(text);
  if (chord) return { action: "press", text: chord[1] };
  if (text === "click") return { action: "click" };
  const record = /^record (\d+)(?: seconds?)?$/.exec(text);
  if (record) return { action: "record", seconds: +record[1] };
  return quickCommand(text, language);
}

// Resolve a short follow-up only after a successful local scroll. Never infer
// clicks, target coordinates, or a direction from a model's previous actions.
class LocalCommands {
  constructor(now = () => performance.now()) {
    this.now = now;
  }
  reset() {
    this.previous = null;
  }
  match(input, language) {
    const previous = this.previous;
    this.reset();
    if (
      previous &&
      this.now() - previous.at < 15000 &&
      /^(?:a little more|a bit more|scroll a little more)$/.test(spoken(input))
    )
      return { action: "scroll", dy: previous.direction * 200 };
    return local(input, language);
  }
  completed(step) {
    if (step.action === "scroll" && step.dy)
      this.previous = { at: this.now(), direction: Math.sign(step.dy) };
  }
}
const actions = [
  "open",
  "navigate",
  "move",
  "click",
  "double_click",
  "right_click",
  "scroll",
  "press",
  "type",
  "label",
  "box",
  "line",
  "copy_region",
  "record",
  "wait",
  "list_windows",
  "focus_window",
  "maximize_window",
  "minimize_window",
  "close_window",
  "click_element",
  "set_text",
];
const number = { type: "number", minimum: 0, maximum: 1000 };
const element = {
  type: "integer",
  minimum: 1,
  description: "UIA element ID (#N) from the interactive elements list.",
};
const maxSteps = 8;
const tool = {
  type: "function",
  name: "desktop",
  description: `Perform 1–${maxSteps} ordered actions per call, including waits. All positions and dimensions use 0 to 1000 on each axis. Inspect the new screen before the next batch.`,
  parameters: {
    type: "object",
    required: ["steps"],
    properties: {
      steps: {
        type: "array",
        minItems: 1,
        maxItems: maxSteps,
        items: {
          type: "object",
          required: ["action"],
          properties: {
            action: { type: "string", enum: actions },
            x: number,
            y: number,
            w: number,
            h: number,
            text: {
              type: "string",
              description:
                "App name (any installed app), URL for navigate, literal text for type/set_text, or key chord for press.",
            },
            dy: {
              type: "integer",
              description: "Scroll amount. Positive down.",
            },
            seconds: {
              type: "number",
              description: "Recording length, 1–15 seconds",
            },
            element,
          },
        },
      },
    },
  },
};
const flatTool = {
  type: "function",
  name: "desktop",
  description:
    "Perform one desktop action. All positions and dimensions use 0 to 1000 on each axis. Inspect the new screen before the next action.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["action"],
    properties: {
      action: { type: "string", enum: actions },
      x: {
        type: "number",
        minimum: 0,
        maximum: 1000,
        description: "Horizontal coordinate 0-1000 as a single number.",
      },
      y: {
        type: "number",
        minimum: 0,
        maximum: 1000,
        description: "Vertical coordinate 0-1000 as a single number.",
      },
      w: number,
      h: number,
      text: {
        type: "string",
        description:
          "App name (any installed app), URL for navigate, literal text for type/set_text, or key chord for press.",
      },
      dy: {
        type: "integer",
        description: "Scroll amount. Positive down.",
      },
      seconds: {
        type: "number",
        description: "Recording length, 1–15 seconds",
      },
      element,
    },
  },
};
const appAliases = {
  浏览器: "browser",
  "google chrome": "chrome",
  谷歌浏览器: "chrome",
  "microsoft edge": "edge",
  微软浏览器: "edge",
  edge浏览器: "edge",
  "msedge.exe": "edge",
  微信: "wechat",
  weixin: "wechat",
  "wechat.exe": "wechat",
  "weixin.exe": "wechat",
  腾讯qq: "qq",
  "qq.exe": "qq",
  "vs code": "vscode",
  "visual studio code": "vscode",
  code: "vscode",
  "code.exe": "vscode",
  飞书: "feishu",
  lark: "feishu",
  钉钉: "dingtalk",
  网易云: "cloudmusic",
  网易云音乐: "cloudmusic",
  "wps office": "wps",
  资源管理器: "files",
  文件资源管理器: "files",
  explorer: "files",
  "explorer.exe": "files",
  记事本: "notepad",
  "notepad.exe": "notepad",
  计算器: "calculator",
  "calc.exe": "calculator",
  设置: "settings",
  文件: "files",
  下载: "downloads",
  桌面: "desktop",
  文档: "documents",
  图片: "pictures",
  视频: "videos",
  音乐: "music",
};
const keyAliases = {
  control: "ctrl",
  ctl: "ctrl",
  cmd: "primary",
  command: "primary",
  win: "meta",
  windows: "meta",
  super: "meta",
  os: "meta",
  gui: "meta",
  option: "alt",
  opt: "alt",
  return: "enter",
  cr: "enter",
  esc: "escape",
  del: "delete",
  bs: "backspace",
  back: "backspace",
  spacebar: "space",
  "space bar": "space",
  arrowup: "up",
  arrow_up: "up",
  "arrow up": "up",
  arrowdown: "down",
  arrow_down: "down",
  "arrow down": "down",
  arrowleft: "left",
  arrow_left: "left",
  "arrow left": "left",
  arrowright: "right",
  arrow_right: "right",
  "arrow right": "right",
  pgup: "pageup",
  page_up: "pageup",
  "page up": "pageup",
  prior: "pageup",
  pgdn: "pagedown",
  page_down: "pagedown",
  "page down": "pagedown",
  next: "pagedown",
  ins: "insert",
  caps: "capslock",
  caps_lock: "capslock",
  "caps lock": "capslock",
  plus: "=",
  equal: "=",
  equals: "=",
  minus: "-",
  dash: "-",
  hyphen: "-",
  comma: ",",
  period: ".",
  dot: ".",
  slash: "/",
  forwardslash: "/",
  backslash: "\\",
  semicolon: ";",
  quote: "'",
  apostrophe: "'",
  backquote: "`",
  grave: "`",
  tilde: "`",
  bracketleft: "[",
  leftbracket: "[",
  bracketright: "]",
  rightbracket: "]",
};
function normalizeShortcut(value) {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed === "+") return "=";
  // Preserve trailing "+" key in chords like "ctrl++" or "primary + +".
  const endsWithPlus = /\+\s*\+$/.test(trimmed);
  const body = endsWithPlus ? trimmed.replace(/\+\s*\+$/, "") : trimmed;
  const parts = body
    .split("+")
    .map((s) => s.trim().toLowerCase())
    .map((k) => keyAliases[k] || k);
  if (endsWithPlus) parts.push("=");
  return parts.join("+");
}
function normalizeStep(raw) {
  if (!raw || typeof raw !== "object") return raw;
  const s = { ...raw };
  if (Array.isArray(s.x)) {
    if (s.x.length >= 2 && s.y == null) {
      s.y = Number(s.x[1]);
      s.x = Number(s.x[0]);
    } else if (s.x.length >= 1) {
      s.x = Number(s.x[0]);
    }
  }
  if (Array.isArray(s.y) && s.y.length >= 1) s.y = Number(s.y[0]);
  for (const k of ["x", "y", "w", "h", "dy", "seconds"]) {
    if (typeof s[k] === "string" && s[k].trim() !== "") {
      const n = Number(s[k]);
      if (Number.isFinite(n)) s[k] = n;
    }
  }
  if (s.element != null && typeof s.element === "string") {
    const match = /^#?\s*(\d+)$/.exec(s.element.trim());
    if (match) s.element = Number(match[1]);
  }
  if (s.action === "open" && typeof s.text === "string") {
    const trimmed = s.text.trim();
    const key = trimmed.toLowerCase();
    s.text = appAliases[key] || (appNames.includes(key) ? key : trimmed);
  }
  if (s.action === "navigate" && typeof s.text === "string")
    s.text = s.text.trim();
  if (
    [
      "focus_window",
      "maximize_window",
      "minimize_window",
      "close_window",
    ].includes(s.action) &&
    typeof s.text === "string"
  ) {
    s.text = s.text.trim();
  }
  if (s.action === "click" && s.element != null && s.x == null && s.y == null) {
    s.action = "click_element";
  }
  if (s.action === "type" && s.element != null) {
    s.action = "set_text";
  }
  if (s.action === "press" && typeof s.text === "string") {
    s.text = normalizeShortcut(s.text);
  }
  return s;
}
function normalizeSteps(args) {
  let raw = args?.steps;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {}
  }
  if (Array.isArray(raw)) return raw.map(normalizeStep);
  if (Array.isArray(args)) return args.map(normalizeStep);
  if (args && typeof args === "object" && typeof args.action === "string")
    return [normalizeStep(args)];
  return raw;
}
function validate(steps) {
  if (!Array.isArray(steps) || !steps.length || steps.length > maxSteps)
    throw Error(`Expected 1–${maxSteps} actions`);
  for (const s of steps) {
    if (!s || !actions.includes(s.action)) throw Error("Unsupported action");
    const { action: a, x, y, w, h } = s;
    if (
      ["type", "press", "label", "set_text"].includes(a) &&
      (typeof s.text !== "string" || !s.text || s.text.length > 5000)
    )
      throw Error("Invalid text");
    if (a === "open") {
      if (typeof s.text !== "string") throw Error("Unsupported app");
      const app = s.text.trim();
      if (!app || app.length > 80) throw Error("Invalid text");
      if (dangerousAppChars.test(app) || blockedApps.has(app.toLowerCase()))
        throw Error("Unsupported app");
    }
    if (a === "navigate") {
      if (
        typeof s.text !== "string" ||
        s.text.length > 2048 ||
        !/^https?:\/\//i.test(s.text)
      )
        throw Error("Invalid URL");
      let url;
      try {
        url = new URL(s.text);
      } catch {
        throw Error("Invalid URL");
      }
      if (url.protocol !== "http:" && url.protocol !== "https:")
        throw Error("Invalid URL");
    }
    if (
      ["focus_window", "close_window"].includes(a) &&
      (typeof s.text !== "string" || !s.text.trim() || s.text.length > 5000)
    )
      throw Error("Invalid text");
    if (
      ["maximize_window", "minimize_window"].includes(a) &&
      s.text != null &&
      (typeof s.text !== "string" || s.text.length > 5000)
    )
      throw Error("Invalid text");
    if (
      ["click_element", "set_text"].includes(a) &&
      (!Number.isInteger(s.element) || s.element < 1)
    )
      throw Error("Invalid element");
    if (a === "scroll" && (!Number.isInteger(s.dy) || Math.abs(s.dy) > 3000))
      throw Error("Invalid scroll amount");
    if (
      a === "record" &&
      (!Number.isInteger(s.seconds) || s.seconds < 1 || s.seconds > 15)
    )
      throw Error("Record 1–15 seconds");
    if (
      ["move", "label", "line", "box", "copy_region"].includes(a) ||
      x != null ||
      y != null
    ) {
      if (![x, y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000))
        throw Error("Invalid position");
    }
    if (
      ["box", "line", "copy_region"].includes(a) &&
      (![w, h].every((n) => Number.isFinite(n) && n > 0) ||
        x + w > 1000 ||
        y + h > 1000)
    )
      throw Error("Invalid region");
  }
  return steps;
}
module.exports = {
  local,
  LocalCommands,
  programs,
  folders,
  validate,
  normalizeSteps,
  normalizeShortcut,
  tool,
  flatTool,
  maxSteps,
};
