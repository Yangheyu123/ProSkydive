const HIDDEN_COMPONENT_PROCESSES = new Set([
  "wechat",
  "weixin",
  "qq",
  "t3code",
  "t3-code",
  "t3 code",
  "electron",
]);

const BROWSER_PROCESSES = new Set([
  "chrome",
  "msedge",
  "brave",
  "chromium",
  "firefox",
  "opera",
  "vivaldi",
  "arc",
]);

const KEYBOARD_FIRST_PROCESSES = new Set([
  ...HIDDEN_COMPONENT_PROCESSES,
  ...BROWSER_PROCESSES,
  "code",
  "discord",
  "slack",
  "teams",
  "spotify",
  "notion",
  "figma",
]);

const GENERIC_TARGETS = new Set([
  "button",
  "btn",
  "icon",
  "link",
  "menu",
  "tab",
  "item",
  "control",
  "element",
  "window",
  "input",
  "field",
  "textbox",
  "text box",
  "text",
  "edit",
  "click",
  "it",
  "this",
  "that",
  "here",
  "there",
  "按钮",
  "按键",
  "图标",
  "链接",
  "菜单",
  "标签",
  "选项",
  "控件",
  "窗口",
  "输入框",
  "文本框",
  "输入",
  "点击",
  "这个",
  "那个",
  "这里",
  "那里",
  "它",
  "他",
  "她",
]);

function processStem(processName) {
  const raw = String(processName ?? "")
    .normalize("NFC")
    .trim()
    .toLowerCase();
  if (!raw) return "";
  const base = raw.split(/[\\/]/).pop() || "";
  return base.replace(/\.exe$/, "");
}

function isCustomDrawnProcess(processName) {
  return HIDDEN_COMPONENT_PROCESSES.has(processStem(processName));
}

function chooseInputStrategy({
  processName,
  controlType,
  hasValuePattern,
  isElectron,
} = {}) {
  const stem = processStem(processName);
  if (
    isElectron === true ||
    KEYBOARD_FIRST_PROCESSES.has(stem) ||
    HIDDEN_COMPONENT_PROCESSES.has(stem)
  ) {
    return "keyboard";
  }
  const role = String(controlType ?? "")
    .trim()
    .toLowerCase();
  if (hasValuePattern === true && role === "edit") return "value";
  return "keyboard";
}

function splitUnicodeChunks(text, maxChars = 40) {
  const value = String(text ?? "");
  if (!value) return [];
  const limit = Math.max(1, Math.floor(maxChars));
  let segments;
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter(undefined, {
      granularity: "grapheme",
    });
    segments = Array.from(segmenter.segment(value), (part) => part.segment);
  } else {
    segments = Array.from(value);
  }
  const chunks = [];
  let current = "";
  for (const segment of segments) {
    if (segment.length > limit) {
      if (current) {
        chunks.push(current);
        current = "";
      }
      chunks.push(segment);
      continue;
    }
    if (current && current.length + segment.length > limit) {
      chunks.push(current);
      current = "";
    }
    current += segment;
  }
  if (current) chunks.push(current);
  return chunks;
}

function isTakeoverError(error) {
  return Boolean(error && error.takeover === true);
}

function errorMessage(error, fallback) {
  if (error && typeof error.message === "string" && error.message) {
    return error.message;
  }
  if (typeof error === "string" && error) return error;
  return fallback;
}

async function safeCall(fn) {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    if (isTakeoverError(error)) throw error;
    return { ok: false, error };
  }
}

async function typeIntoField({
  text,
  element,
  processName,
  clickElement,
  setValue,
  typeText,
  pressKey,
  readValue,
  delay,
} = {}) {
  const value = String(text ?? "");
  const wait =
    typeof delay === "function"
      ? delay
      : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const target = element && typeof element === "object" ? element : null;
  const patterns = Array.isArray(target?.patterns) ? target.patterns : [];
  const hasValuePattern =
    typeof target?.hasValuePattern === "boolean"
      ? target.hasValuePattern
      : patterns.includes("value");
  const strategy = chooseInputStrategy({
    processName,
    controlType: target?.role ?? target?.controlType,
    hasValuePattern,
    isElectron: target?.isElectron,
  });
  let valueError = null;
  let valueAttempted = false;
  if (strategy === "value" && typeof setValue === "function") {
    valueAttempted = true;
    const result = await safeCall(() => setValue(value));
    if (result.ok) {
      const response = result.value;
      const failed =
        response === false ||
        Boolean(
          response && typeof response === "object" && response.ok === false,
        );
      if (!failed) {
        let observed = null;
        let readable = false;
        if (typeof readValue === "function") {
          const read = await safeCall(() => readValue());
          if (read.ok && typeof read.value === "string") {
            observed = read.value;
            readable = true;
          }
        }
        if (!readable) {
          return { ok: true, method: "value", verified: false };
        }
        if (observed === value) {
          return { ok: true, method: "value", verified: true };
        }
        valueError = "value_verification_failed";
      } else {
        valueError =
          (response && typeof response === "object" && response.error) ||
          "value_failed";
      }
    } else {
      valueError = errorMessage(result.error, "value_failed");
    }
  }
  const norm =
    target?.norm && typeof target.norm === "object" ? target.norm : null;
  if (!norm) {
    return {
      ok: false,
      method: "keyboard",
      verified: false,
      error: valueError || "no_target_rect",
      attemptedValue: valueAttempted,
    };
  }
  if (typeof clickElement === "function") {
    const click = await safeCall(() => clickElement(norm, target));
    if (!click.ok) {
      return {
        ok: false,
        method: "keyboard",
        verified: false,
        error: errorMessage(click.error, "click_failed"),
        attemptedValue: valueAttempted,
      };
    }
    await wait(40);
  } else {
    return {
      ok: false,
      method: "keyboard",
      verified: false,
      error: valueError || "no_click_target",
      attemptedValue: valueAttempted,
    };
  }
  if (typeof typeText !== "function") {
    return {
      ok: false,
      method: "keyboard",
      verified: false,
      error: valueError || "no_type_target",
      attemptedValue: valueAttempted,
    };
  }
  if (typeof pressKey === "function") {
    const selected = await safeCall(() => pressKey("primary+a"));
    if (!selected.ok) {
      return {
        ok: false,
        method: "keyboard",
        verified: false,
        error: errorMessage(selected.error, "select_all_failed"),
        attemptedValue: valueAttempted,
      };
    }
    await wait(30);
  }
  for (const chunk of splitUnicodeChunks(value)) {
    const typed = await safeCall(() => typeText(chunk));
    if (!typed.ok) {
      return {
        ok: false,
        method: "keyboard",
        verified: false,
        error: errorMessage(typed.error, "type_failed"),
        attemptedValue: valueAttempted,
      };
    }
    await wait(12);
  }
  await wait(40);
  if (typeof readValue === "function") {
    const read = await safeCall(() => readValue());
    if (read.ok && typeof read.value === "string") {
      if (read.value === value) {
        return { ok: true, method: "keyboard", verified: true };
      }
      return {
        ok: false,
        method: "keyboard",
        verified: true,
        error: "verification_failed",
        observed: read.value,
        attemptedValue: valueAttempted,
      };
    }
  }
  return { ok: true, method: "keyboard", verified: false };
}

function normalizeLabel(value) {
  return String(value ?? "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function cleanTarget(value) {
  let text = normalizeLabel(value);
  if (!text) return "";
  text = text.replace(/^(?:the )/, "").trim();
  text = text
    .replace(/\s+(?:button|btn|tab|link|icon|item|menu|control|element)$/i, "")
    .trim();
  text = text
    .replace(/\s*(?:按钮|按键|控件|图标|链接|标签|菜单项|选项)$/u, "")
    .trim();
  return text;
}

function usableTarget(target) {
  if (!target) return false;
  if (GENERIC_TARGETS.has(target)) return false;
  if (Array.from(target).length < 2) return false;
  if (!/[\p{L}\p{N}]/u.test(target)) return false;
  return true;
}

function candidateLabels(name) {
  const raw = String(name ?? "").normalize("NFC");
  const normalized = normalizeLabel(raw);
  if (!normalized) return [];
  const variants = new Set([normalized]);
  const withoutParen = normalizeLabel(
    raw.replace(/\s*[([（【][^)\]）】]{0,16}[)\]）】]\s*$/u, ""),
  );
  if (withoutParen) variants.add(withoutParen);
  const withoutRole = normalized
    .replace(/\s+(?:button|btn|tab|link|icon|item|menu|control|element)$/i, "")
    .replace(/\s*(?:按钮|按键|控件|图标|链接|标签|菜单项|选项)$/u, "")
    .trim();
  if (withoutRole) variants.add(withoutRole);
  return [...variants];
}

function rectToNorm(rect, frameSize) {
  if (!rect || typeof rect !== "object") return null;
  const frame = normalizeFrameSize(frameSize);
  if (!frame) return null;
  let left;
  let top;
  let right;
  let bottom;
  if (
    [rect.x, rect.y, rect.w, rect.h].every((n) => Number.isFinite(Number(n)))
  ) {
    left = Number(rect.x);
    top = Number(rect.y);
    right = left + Number(rect.w);
    bottom = top + Number(rect.h);
  } else if (
    [rect.left, rect.top, rect.right, rect.bottom].every((n) =>
      Number.isFinite(Number(n)),
    )
  ) {
    left = Number(rect.left);
    top = Number(rect.top);
    right = Number(rect.right);
    bottom = Number(rect.bottom);
  } else {
    return null;
  }
  if (right <= left || bottom <= top) return null;
  const x = Math.round((500 * (left + right)) / frame.width);
  const y = Math.round((500 * (top + bottom)) / frame.height);
  if (x < 0 || x > 1000 || y < 0 || y > 1000) return null;
  return { x, y };
}

function normCenter(norm) {
  if (!norm || typeof norm !== "object") return null;
  const x = Number(norm.x);
  const y = Number(norm.y);
  const w = Number(norm.w);
  const h = Number(norm.h);
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null;
  const px = Math.round(x + w / 2);
  const py = Math.round(y + h / 2);
  if (px < 0 || px > 1000 || py < 0 || py > 1000) return null;
  return { x: px, y: py };
}

function elementPoint(element, frameSize) {
  const fromNorm = normCenter(element?.norm);
  if (fromNorm) return fromNorm;
  return rectToNorm(element?.rect, frameSize);
}

function matchUiaElements(target, elements) {
  const matches = [];
  const seen = new Set();
  for (const element of Array.isArray(elements) ? elements : []) {
    if (!element || typeof element !== "object") continue;
    if (element.enabled === false) continue;
    if (seen.has(element)) continue;
    const labels = candidateLabels(element.name);
    if (!labels.includes(target)) continue;
    seen.add(element);
    matches.push(element);
  }
  return matches;
}

function normalizeFrameSize(frameSize) {
  if (!frameSize || typeof frameSize !== "object") return null;
  const width = Number(frameSize.width ?? frameSize.w);
  const height = Number(frameSize.height ?? frameSize.h);
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

function ocrLines(words) {
  const lines = [];
  let line = [];
  for (const word of Array.isArray(words) ? words : []) {
    if (!word || typeof word !== "object") continue;
    const text = normalizeLabel(word.text);
    if (text) line.push({ ...word, normalized: text });
    const end = typeof word.flags === "number" ? (word.flags & 2) !== 0 : true;
    if (!end) continue;
    if (line.length) lines.push(line);
    line = [];
  }
  if (line.length) lines.push(line);
  return lines;
}

function matchOcrWords(target, words, frame) {
  const matches = [];
  for (const line of ocrLines(words)) {
    const joined = line.map((word) => word.normalized).join(" ");
    if (joined !== target) continue;
    if (
      line.some((word) => {
        const confidence = Number.isFinite(Number(word.confidence))
          ? Number(word.confidence)
          : 1;
        return confidence < 0.78;
      })
    ) {
      continue;
    }
    const rects = line.map((word) => word.rect);
    if (
      rects.some(
        (rect) =>
          !rect ||
          ![rect.left, rect.top, rect.right, rect.bottom].every((n) =>
            Number.isFinite(Number(n)),
          ),
      )
    ) {
      continue;
    }
    const left = Math.min(...rects.map((rect) => Number(rect.left)));
    const top = Math.min(...rects.map((rect) => Number(rect.top)));
    const right = Math.max(...rects.map((rect) => Number(rect.right)));
    const bottom = Math.max(...rects.map((rect) => Number(rect.bottom)));
    if (right <= left || bottom <= top) continue;
    const x = Math.round((500 * (left + right)) / frame.width);
    const y = Math.round((500 * (top + bottom)) / frame.height);
    if (x < 0 || x > 1000 || y < 0 || y > 1000) continue;
    matches.push({ x, y });
  }
  return matches;
}

function groundingFallback({
  targetText,
  uiaElements,
  ocrWords,
  foreground,
  frameSize,
} = {}) {
  const target = cleanTarget(targetText);
  if (!usableTarget(target)) return { kind: "none" };
  const uiaMatches = matchUiaElements(target, uiaElements);
  if (uiaMatches.length > 1) return { kind: "none" };
  if (uiaMatches.length === 1) {
    const element = uiaMatches[0];
    const point = elementPoint(element, frameSize);
    return point ? { kind: "uia", element, point } : { kind: "uia", element };
  }
  const frame = normalizeFrameSize(frameSize);
  if (!frame) return { kind: "none" };
  const ocrMatches = matchOcrWords(target, ocrWords, frame);
  if (ocrMatches.length !== 1) return { kind: "none" };
  return { kind: "ocr", point: ocrMatches[0] };
}

function foregroundProcessName(foreground) {
  if (typeof foreground === "string") return foreground;
  if (!foreground || typeof foreground !== "object") return "";
  return (
    foreground.process ||
    foreground.processName ||
    foreground.app ||
    foreground.name ||
    ""
  );
}

function formatHiddenComponentHint(foreground) {
  const stem = processStem(foregroundProcessName(foreground));
  if (!HIDDEN_COMPONENT_PROCESSES.has(stem)) return "";
  return "当前窗口为自绘/Electron 应用，UIA 可能未暴露控件；请直接按截图用 0–1000 坐标点击，或结合 OCR/视觉定位，不要声称无法操作。";
}

module.exports = {
  chooseInputStrategy,
  typeIntoField,
  groundingFallback,
  formatHiddenComponentHint,
  isCustomDrawnProcess,
  splitUnicodeChunks,
};
