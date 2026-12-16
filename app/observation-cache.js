const crypto = require("node:crypto");

const DEFAULT_TTL_MS = 1200;
const DEFAULT_MAX_CHARS = 1400;
const MAX_DELTA_CHARS = 400;

function clampMaxChars(value, fallback = DEFAULT_MAX_CHARS) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.floor(n));
}

function hashText(text) {
  return crypto
    .createHash("sha1")
    .update(String(text ?? ""))
    .digest("hex");
}

function windowKey(fg) {
  if (!fg || typeof fg !== "object") return "unknown";
  const hwnd = fg.hwnd === undefined || fg.hwnd === null ? "" : String(fg.hwnd);
  const processName = String(fg.process || fg.processName || fg.app || "")
    .trim()
    .toLowerCase();
  return `${hwnd || processName || "unknown"}|${processName}`;
}

function windowTitle(fg) {
  if (!fg || typeof fg !== "object") return "";
  return String(fg.title ?? fg.name ?? "").trim();
}

function collapseWhitespace(line) {
  return String(line ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

const ROLE_PATTERN =
  /^\s*(?:[#\[]\S+\s+)?(?:button|edit|hyperlink|link|menuitem|menu item|tabitem|tab|listitem|checkbox|radiobutton|combobox|treeitem|slider|document|toolbar|textbox|text field|searchbox|option|switch|toggle|spinner)\b/i;
const CLICKABLE_PATTERN =
  /\[(?:clickable|click|invoke|toggle|expandcollapse|selectionitem|onclick)\b/i;
const INTERACTIVE_TAG_PATTERN =
  /^\s*\[#[^\]]+\]\s*(?:a|button|input|select|textarea|summary|option)\b/i;

function isInteractiveLine(line) {
  const text = collapseWhitespace(line);
  if (!text) return false;
  return (
    ROLE_PATTERN.test(text) ||
    CLICKABLE_PATTERN.test(text) ||
    INTERACTIVE_TAG_PATTERN.test(text)
  );
}

function compressElements(text, options = {}) {
  const opts =
    typeof options === "number" ? { maxChars: options } : options || {};
  const maxChars = clampMaxChars(opts.maxChars, DEFAULT_MAX_CHARS);
  if (maxChars <= 0) return "";
  const raw = String(text ?? "").replace(/\r\n?/g, "\n");
  const lines = [];
  let previous = null;
  for (const piece of raw.split("\n")) {
    const line = collapseWhitespace(piece);
    if (!line || line === previous) continue;
    previous = line;
    lines.push(line);
  }
  if (!lines.length) return "";
  let output = lines.join("\n");
  if (output.length <= maxChars) return output;

  const interactive = lines.filter(isInteractiveLine);
  const pool = interactive.length ? interactive : lines;
  const kept = [];
  let total = 0;
  for (const line of pool) {
    const separator = kept.length ? 1 : 0;
    if (total + separator + line.length > maxChars) {
      if (!kept.length) {
        kept.push(line.slice(0, maxChars));
        total = maxChars;
      }
      break;
    }
    kept.push(line);
    total += separator + line.length;
  }
  output = kept.join("\n");
  if (output.length > maxChars) output = output.slice(0, maxChars);
  return output;
}

function splitLines(text) {
  const raw = String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (!raw) return [];
  return raw.split("\n").map((line) => line.trim());
}

function diffLines(prev, next) {
  const a = splitLines(prev);
  const b = splitLines(next);
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix])
    prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  )
    suffix++;
  const removed = a.slice(prefix, a.length - suffix);
  const added = b.slice(prefix, b.length - suffix);
  return { removed, added, changed: removed.length + added.length };
}

function diffNote(prev, next, options = {}) {
  const opts =
    typeof options === "number" ? { maxChars: options } : options || {};
  const maxChars = clampMaxChars(opts.maxChars, MAX_DELTA_CHARS);
  if (maxChars <= 0) return "";
  const before = String(prev ?? "");
  const after = String(next ?? "");
  if (before === after) return "";
  if (!before) return "";
  const { removed, added, changed } = diffLines(before, after);
  if (!changed) return "";
  const parts = [];
  for (const line of removed) parts.push("- " + line);
  for (const line of added) parts.push("+ " + line);
  const body = parts.join("\n");
  if (body.length <= maxChars) return body;
  if (maxChars === 1) return "…";
  return body.slice(0, maxChars - 1) + "…";
}

function estimateTokens(text) {
  const value = String(text ?? "");
  if (!value) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of value) {
    const code = ch.codePointAt(0);
    const isCjk =
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef) ||
      (code >= 0x20000 && code <= 0x2fa1f);
    if (isCjk) cjk++;
    else other++;
  }
  return Math.ceil(cjk + other / 4);
}

class ObservationCache {
  constructor(options = {}) {
    const opts =
      typeof options === "number" ? { ttlMs: options } : options || {};
    const ttl = Number(opts.ttlMs);
    this.ttlMs =
      Number.isFinite(ttl) && ttl >= 0 ? Math.floor(ttl) : DEFAULT_TTL_MS;
    this._now = typeof opts.now === "function" ? opts.now : () => Date.now();
    this.enabled = opts.enabled !== false;
    this.entries = new Map();
    this.activeKey = null;
    this.maxEntries =
      Number.isFinite(Number(opts.maxEntries)) && Number(opts.maxEntries) > 0
        ? Math.floor(Number(opts.maxEntries))
        : 8;
    this.stats = {
      hits: 0,
      misses: 0,
      stores: 0,
      invalidations: 0,
      rawChars: 0,
      sentChars: 0,
      savedChars: 0,
      estimatedTokensSaved: 0,
    };
  }

  setEnabled(enabled) {
    const next = Boolean(enabled);
    if (!next && this.enabled) this.invalidate();
    this.enabled = next;
    return this.enabled;
  }

  invalidate(key) {
    if (key === undefined || key === null) {
      this.entries.clear();
      this.activeKey = null;
    } else {
      const id = String(key);
      this.entries.delete(id);
      if (this.activeKey === id) this.activeKey = null;
    }
    this.stats.invalidations += 1;
  }

  prune() {
    const now = this._now();
    for (const [key, entry] of this.entries) {
      if (now - entry.at > this.ttlMs) this.entries.delete(key);
    }
  }

  resolve(key, title) {
    if (key && typeof key === "object") {
      return {
        id: windowKey(key),
        title: title === undefined ? windowTitle(key) : String(title ?? ""),
      };
    }
    return {
      id: String(key),
      title: title === undefined ? undefined : String(title ?? ""),
    };
  }

  getEntry(key, title) {
    if (!this.enabled) {
      this.stats.misses += 1;
      return null;
    }
    const { id, title: expected } = this.resolve(key, title);
    if (this.activeKey !== null && this.activeKey !== id) {
      this.entries.clear();
      this.stats.invalidations += 1;
    }
    this.activeKey = id;
    const entry = this.entries.get(id);
    if (!entry) {
      this.stats.misses += 1;
      return null;
    }
    const expectedTitle = expected === undefined ? entry.title : expected;
    if (this._now() - entry.at > this.ttlMs || entry.title !== expectedTitle) {
      this.entries.delete(id);
      this.stats.misses += 1;
      return null;
    }
    this.stats.hits += 1;
    return entry;
  }

  get(key, title) {
    const entry = this.getEntry(key, title);
    return entry ? entry.text : null;
  }

  set(key, value, options = {}) {
    const opts =
      typeof options === "string" ? { title: options } : options || {};
    const resolved = this.resolve(key, opts.title);
    const id = resolved.id;
    const title = resolved.title === undefined ? "" : resolved.title;
    const text = String(value ?? "");
    const raw = opts.rawText !== undefined ? String(opts.rawText) : text;
    const entry = {
      key: id,
      text,
      title,
      source: opts.source,
      hash: opts.hash || hashText(text),
      rawHash: opts.rawHash || hashText(raw),
      at: this._now(),
      rawChars: raw.length,
      chars: text.length,
      tokens: estimateTokens(text),
    };
    if (!this.enabled) return entry;
    if (this.activeKey !== null && this.activeKey !== id) {
      this.entries.clear();
      this.stats.invalidations += 1;
    }
    this.activeKey = id;
    this.entries.delete(id);
    this.entries.set(id, entry);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      this.entries.delete(oldest);
    }
    this.stats.stores += 1;
    this.stats.rawChars += entry.rawChars;
    this.stats.sentChars += entry.chars;
    this.stats.savedChars += Math.max(0, entry.rawChars - entry.chars);
    return entry;
  }

  record(entry, sentText) {
    if (!entry) return;
    const sent = String(sentText ?? "");
    const sentTokens = estimateTokens(sent);
    const fullTokens = entry.tokens;
    this.stats.sentChars += sent.length;
    this.stats.estimatedTokensSaved += Math.max(0, fullTokens - sentTokens);
  }

  note(previous, next) {
    if (!previous || !next) return "";
    if (previous.hash === next.hash) return "";
    return diffNote(previous.text, next.text);
  }

  clear() {
    this.entries.clear();
    this.activeKey = null;
  }
}

const observationCache = new ObservationCache();

module.exports = {
  ObservationCache,
  compressElements,
  diffNote,
  estimateTokens,
  windowKey,
  windowTitle,
  hashText,
  observationCache,
  default: observationCache,
};
