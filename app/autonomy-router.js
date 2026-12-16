// Zero-token intent router: resolves a short, unambiguous utterance into one
// direct desktop action before any model is consulted. Strictness is the
// feature: anything compound, destructive, vague or long falls through to the
// model. Mirrors the matching discipline of app/win-uia.js matchElementCommand
// (tiered exact/prefix/contains, unique match required, no fuzzy guessing).
const MAX_UTTERANCE_CHARS = 60;
const MAX_QUERY_CHARS = 50;
const MAX_APP_CHARS = 30;
const COMPOUND_PATTERN = /(?:然后|并且|并|再|接着|\b(?:and|then)\b)/i;
const DESTRUCTIVE_PATTERN =
  /(?:删除|删掉|移除|卸载|格式化|注销|关机|重启|重新启动|清空|清掉|付款|支付|转账|汇款|下单|提交订单|发送给|\b(?:delete|remove|uninstall|format|shutdown|power\s?off|reboot|restart|pay|payment|checkout|transfer|erase|wipe|del)\b)/i;
const WAKE_PREFIX = /^(?:(?:hey|ok|okay|你好)\s*)?(?:opensky|open\s*sky)\s*/i;
const ZH_POLITE_PREFIX =
  /^(?:能不能帮我|可不可以帮我|可以帮我|请帮我|麻烦帮我|麻烦你|麻烦|帮我一下|帮我|帮忙|能不能|可不可以|可以|劳驾|给我|请)+/u;
const EN_POLITE_PREFIX =
  /^(?:please\s+|can\s+you\s+|could\s+you\s+|would\s+you\s+|will\s+you\s+|help\s+me\s+)+/i;
const CLICK_VERB_ZH = /^(?:点击|单击|点一下|点下|点|按一下|按下|按)/u;
const CLICK_VERB_EN =
  /^(?:click|press|tap|push|hit)\s+(?:on\s+|at\s+|the\s+|a\s+|an\s+)*/i;
const TYPE_VERB = /^(?:输入|键入|填写)\s*[:：,，]?\s*/u;
const SEARCH_VERB = /^(?:搜索|搜一下|search\s+for|search)\s*[:：,，]?\s*/i;
const OPEN_VERB = /^(?:打开|启动|开启|open|launch|start)\s*[:：]?\s*/i;
const TARGET_LEADING_ZH = /^(?:这个|那个|该|一下)+/u;
const TARGET_TRAILING_ZH =
  /(?:按钮|按键|控件|图标|这个|那个|一下|吧|啊|呀|哦|呗|了|吗|嘛)+$/u;
const TARGET_TRAILING_EN =
  /(?:\s+|\s*(?:button|btn|icon|link|menu|tab|item|key))+$/i;
const NOISE_TARGETS = new Set([
  "it",
  "this",
  "that",
  "them",
  "here",
  "there",
  "button",
  "控件",
  "按钮",
  "它",
  "他",
  "她",
  "这里",
  "那里",
  "这个",
  "那个",
]);
const INTERACTIVE_ROLES = new Set([
  "button",
  "edit",
  "hyperlink",
  "menuitem",
  "tabitem",
  "listitem",
  "checkbox",
  "radiobutton",
  "combobox",
  "treeitem",
  "slider",
  "document",
  "toolbar",
]);
const EDITABLE_ROLES = new Set(["edit"]);
const BROWSER_PROCESSES = new Set([
  "chrome.exe",
  "msedge.exe",
  "brave.exe",
  "chromium.exe",
  "firefox.exe",
]);
const BLOCKED_APPS = new Set([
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
const WEBSITE_WORDS =
  /(?:官网|网站|网页|页面|链接|website|homepage|landing|\bpage\b|\bsite\b|\blink\b)/i;
const CONJUNCTION = /(?:和|与|跟|以及|\bor\b)/i;
const URL_PATTERN = /https?:\/\/[^\s"'<>（）【】\[\]{}，。；！？、]+/i;

function normalize(value) {
  return String(value ?? "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function stripWakePrefix(text) {
  return text.replace(WAKE_PREFIX, "").trim();
}

function stripPolitePrefix(text) {
  let rest = text;
  for (;;) {
    const next = rest
      .replace(ZH_POLITE_PREFIX, "")
      .replace(EN_POLITE_PREFIX, "")
      .trim();
    if (next === rest) return rest;
    rest = next;
  }
}

function cleanClickTarget(raw) {
  let rest = raw
    .trim()
    .replace(TARGET_LEADING_ZH, "")
    .trim()
    .replace(TARGET_TRAILING_ZH, "")
    .trim()
    .replace(TARGET_TRAILING_EN, " ")
    .trim();
  if (!rest || NOISE_TARGETS.has(rest)) return null;
  return rest;
}

function enabled(element) {
  return (
    Boolean(element) && element.enabled !== false && element.disabled !== true
  );
}

function clickableElements(context) {
  const list = Array.isArray(context?.cachedElements)
    ? context.cachedElements
    : [];
  return list.filter(
    (el) =>
      enabled(el) &&
      typeof el.name === "string" &&
      el.name.trim() &&
      (el.clickable === true || INTERACTIVE_ROLES.has(el.role)),
  );
}

function editableElements(context) {
  const list = Array.isArray(context?.cachedElements)
    ? context.cachedElements
    : [];
  return list.filter(
    (el) =>
      enabled(el) &&
      typeof el.index === "number" &&
      (el.editable === true || EDITABLE_ROLES.has(el.role)),
  );
}

// Tiered strict match: exact names first, then prefix, then contains. The
// chosen tier must resolve to exactly one element or the route is rejected.
function findClickMatch(target, elements) {
  const needle = String(target ?? "")
    .trim()
    .toLowerCase();
  if ([...needle].length < 2) return null;
  const exact = [];
  const prefix = [];
  const contains = [];
  for (const element of elements) {
    const name = String(element.name ?? "")
      .trim()
      .toLowerCase();
    if (!name) continue;
    if (name === needle) exact.push(element);
    else if (name.startsWith(needle)) prefix.push(element);
    else if (name.includes(needle)) contains.push(element);
  }
  const tier = exact.length ? exact : prefix.length ? prefix : contains;
  if (tier.length !== 1) return null;
  const match = tier[0];
  return {
    action: "click_element",
    element: match.index,
    text: match.name,
    role: match.role,
  };
}

function extractUrl(raw) {
  const match = URL_PATTERN.exec(raw);
  if (!match) return null;
  const url = match[0].replace(/[)\].,;:!?"'）】]+$/g, "");
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function isBrowserForeground(context) {
  const fg = context?.foreground;
  if (!fg || typeof fg !== "object") return true;
  const process = String(fg.process || "").toLowerCase();
  if (!process) return true;
  return BROWSER_PROCESSES.has(process);
}

function routeClick(normalized, context) {
  const rest = stripPolitePrefix(normalized);
  let target = null;
  const zh = CLICK_VERB_ZH.exec(rest);
  if (zh) target = rest.slice(zh[0].length);
  else {
    const en = CLICK_VERB_EN.exec(rest);
    if (en) target = rest.slice(en[0].length);
  }
  if (target == null) return null;
  const cleaned = cleanClickTarget(target);
  if (!cleaned) return null;
  return findClickMatch(cleaned, clickableElements(context));
}

function routeType(rawWake, context) {
  const rest = stripPolitePrefix(rawWake);
  const match = TYPE_VERB.exec(rest);
  if (!match) return null;
  const text = rest.slice(match[0].length).trim();
  if (!text) return null;
  const editable = editableElements(context);
  if (editable.length !== 1) return null;
  return {
    action: "set_text",
    element: editable[0].index,
    text,
    role: editable[0].role,
  };
}

function routeSearch(rawWake, context) {
  if (!isBrowserForeground(context)) return null;
  const rest = stripPolitePrefix(rawWake);
  const match = SEARCH_VERB.exec(rest);
  if (!match) return null;
  const query = rest
    .slice(match[0].length)
    .replace(/\s+/g, " ")
    .trim()
    .replace(/(?:吗|呢|吧)$/u, "")
    .trim();
  if (!query || [...query].length > MAX_QUERY_CHARS) return null;
  return { url: `https://www.bing.com/search?q=${encodeURIComponent(query)}` };
}

function routeOpen(normalized, context) {
  const rest = stripPolitePrefix(normalized);
  const match = OPEN_VERB.exec(rest);
  if (!match) return null;
  const app = rest.slice(match[0].length).trim();
  if (!app || app.length > MAX_APP_CHARS) return null;
  if (NOISE_TARGETS.has(app) || WEBSITE_WORDS.test(app)) return null;
  if (CONJUNCTION.test(app)) return null;
  const tokens = app.split(" ").filter(Boolean);
  if (!tokens.length || tokens.length > 3) return null;
  if (/[\u4e00-\u9fff]/.test(app) && [...app].length > 12) return null;
  if (/(?:的|是|了|吗|呢|吧|啊|呀|哦)/u.test(app)) return null;
  const lower = app.toLowerCase();
  for (const candidate of [lower, tokens[0], tokens[0].replace(/\.exe$/, "")]) {
    if (BLOCKED_APPS.has(candidate)) return null;
  }
  return { text: app };
}

// Resolve a short utterance to one direct action, or { kind: "none" } when any
// guard is uncertain. Never throws; the model path remains the fallback.
function routeUtterance(text, context = {}) {
  const raw = String(text ?? "").trim();
  const none = { kind: "none" };
  if (!raw) return none;
  if ([...raw].length > MAX_UTTERANCE_CHARS) return none;
  const normalized = normalize(stripWakePrefix(raw));
  if (!normalized) return none;
  if (DESTRUCTIVE_PATTERN.test(normalized)) return none;
  if (COMPOUND_PATTERN.test(normalized)) return none;

  const url = extractUrl(raw);
  if (url) return { kind: "navigate", url };
  const rawWake = stripWakePrefix(raw).trim();

  const click = routeClick(normalized, context);
  if (click) return { kind: "l0_click", step: click };

  const type = routeType(rawWake, context);
  if (type) return { kind: "l0_type", step: type };

  const search = routeSearch(rawWake, context);
  if (search) return { kind: "web_search", url: search.url };

  const app = routeOpen(normalized, context);
  if (app) return { kind: "open_app", text: app.text };

  return none;
}

function explainRoute(route) {
  switch (route?.kind) {
    case "l0_click":
      return `L0 直击：点击 ${route.step.text}`;
    case "l0_type":
      return `L0 直击：输入「${String(route.step.text).slice(0, 12)}」`;
    case "web_search":
      return "L0 直击：联网搜索";
    case "open_app":
      return `L0 直击：打开 ${route.text}`;
    case "navigate":
      return "L0 直击：打开网页";
    default:
      return "未命中快速路径，交给模型";
  }
}

module.exports = { routeUtterance, explainRoute };
