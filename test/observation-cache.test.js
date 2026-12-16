const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const cacheModule = require("../app/observation-cache");
const {
  ObservationCache,
  compressElements,
  diffNote,
  estimateTokens,
  observationCache,
  windowKey,
  windowTitle,
  default: defaultCache,
} = cacheModule;

test("exports named helpers and a default singleton", () => {
  assert.equal(typeof ObservationCache, "function");
  assert.equal(typeof compressElements, "function");
  assert.equal(typeof diffNote, "function");
  assert.equal(typeof estimateTokens, "function");
  assert.ok(observationCache instanceof ObservationCache);
  assert.equal(defaultCache, observationCache);
});

test("estimateTokens approximates CJK per char and ASCII per four chars", () => {
  assert.equal(estimateTokens(""), 0);
  assert.equal(estimateTokens(null), 0);
  assert.equal(estimateTokens("abcd"), 1);
  assert.equal(estimateTokens("abcdefgh"), 2);
  assert.equal(estimateTokens("你好世界"), 4);
  assert.equal(estimateTokens("你好abcd"), 3);
});

test("compressElements collapses whitespace and dedupes consecutive lines", () => {
  const input = [
    '#1 button   "OK"',
    '#1 button "OK"',
    '#2 edit   "Search"   =   "hello"',
    "",
    '#2 edit "Search" = "hello"',
    '#3 link "More"',
  ].join("\r\n");
  const result = compressElements(input, { maxChars: 500 });
  assert.equal(
    result,
    ['#1 button "OK"', '#2 edit "Search" = "hello"', '#3 link "More"'].join(
      "\n",
    ),
  );
  assert.equal(compressElements("", { maxChars: 100 }), "");
  assert.equal(compressElements('#1 button "OK"', { maxChars: 0 }), "");
});

test("compressElements drops non-interactive lines before truncating", () => {
  const input = [
    '#1 control "Decorative panel"',
    '#2 text "Just some copy"',
    '#3 button "Save"',
    '#4 edit "Name" = "Ada"',
    '#5 control "Footer"',
    '#6 hyperlink "Help"',
  ].join("\n");
  const result = compressElements(input, { maxChars: 90 });
  assert.ok(result.length <= 90);
  assert.match(result, /button "Save"/);
  assert.match(result, /edit "Name"/);
  assert.doesNotMatch(result, /Decorative panel/);
  assert.doesNotMatch(result, /Just some copy/);
});

test("compressElements keeps DOM interactive tags and never exceeds maxChars", () => {
  const input = [
    '[#1] div "wrapper"',
    '[#2] a "Home"',
    '[#3] input "Email"',
    '[#4] button "Submit"',
    '[#5] div "footer"',
  ].join("\n");
  const result = compressElements(input, { maxChars: 40 });
  assert.ok(result.length <= 40);
  assert.ok(result.startsWith('[#2] a "Home"'));
  assert.doesNotMatch(result, /wrapper/);
  const tiny = compressElements('[#1] button "A very long button label"', {
    maxChars: 12,
  });
  assert.equal(tiny.length, 12);
});

test("diffNote returns only added and removed lines and caps at 400 chars", () => {
  const prev = ['#1 button "Save"', '#2 edit "Name"', '#3 link "Help"'].join(
    "\n",
  );
  const next = ['#1 button "Save"', '#2 edit "Email"', '#3 link "Help"'].join(
    "\n",
  );
  const note = diffNote(prev, next);
  assert.match(note, /- #2 edit "Name"/);
  assert.match(note, /\+ #2 edit "Email"/);
  assert.doesNotMatch(note, /#1 button/);
  assert.doesNotMatch(note, /#3 link/);
  assert.equal(diffNote(prev, prev), "");
  assert.equal(diffNote("", next), "");

  const huge = diffNote(
    prev,
    Array.from({ length: 100 }, (_, i) => `#${i} button "Button ${i}"`).join(
      "\n",
    ),
  );
  assert.ok(huge.length <= 400);
  assert.ok(huge.length > 0);
  assert.match(huge, /^[-+]/);
});

test("ObservationCache serves fresh observations until TTL, invalidate, or toggle", () => {
  let now = 1000;
  const cache = new ObservationCache({ ttlMs: 1200, now: () => now });
  const fg = { hwnd: 42, process: "Code.exe", title: "main.js" };
  assert.equal(cache.get(fg), null);
  const entry = cache.set(fg, '#1 button "Run"');
  assert.equal(entry.hash.length, 40);
  assert.equal(cache.get(fg), '#1 button "Run"');
  assert.equal(cache.stats.hits, 1);

  now += 500;
  assert.equal(cache.get(fg), '#1 button "Run"');
  now += 800;
  assert.equal(cache.get(fg), null);

  cache.set(fg, '#1 button "Run"');
  cache.invalidate();
  assert.equal(cache.get(fg), null);

  cache.set(fg, '#1 button "Run"');
  cache.setEnabled(false);
  assert.equal(cache.get(fg), null);
  cache.set(fg, '#1 button "Run"');
  assert.equal(cache.get(fg), null);
  cache.setEnabled(true);
  assert.equal(cache.get(fg), null);
  cache.set(fg, '#1 button "Run"');
  assert.equal(cache.get(fg), '#1 button "Run"');
});

test("ObservationCache invalidates on foreground key or title change", () => {
  let now = 0;
  const cache = new ObservationCache({ ttlMs: 1200, now: () => now });
  const first = { hwnd: 1, process: "notepad.exe", title: "notes.txt" };
  cache.set(first, '#1 edit "Text"');
  assert.equal(cache.get(first), '#1 edit "Text"');

  const retitled = { ...first, title: "notes.txt - Edited" };
  assert.equal(cache.get(retitled), null);

  cache.set(retitled, '#1 edit "Text" 2');
  assert.equal(cache.get(retitled), '#1 edit "Text" 2');

  const other = { hwnd: 2, process: "notepad.exe", title: "other.txt" };
  assert.equal(cache.get(other), null);
  assert.notEqual(windowKey(first), windowKey(other));
  assert.equal(windowTitle(first), "notes.txt");
});

test("ObservationCache supports key/title calls and records token savings", () => {
  const cache = new ObservationCache({ ttlMs: 1200 });
  const key = "hwnd:7|chrome.exe";
  cache.set(key, '#1 button "A"', {
    title: "Page",
    rawText: '#1 button "A"\n' + "x".repeat(400),
  });
  assert.equal(cache.get(key, "Page"), '#1 button "A"');
  assert.equal(cache.get(key, "Other"), null);
  assert.ok(cache.stats.savedChars > 0);
  assert.ok(cache.stats.rawChars > cache.stats.sentChars);
});

test("app/main.js wires the observation cache into cached observations", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "app", "main.js"),
    "utf8",
  );
  assert.match(source, /require\("\.\/observation-cache"\)/);
  assert.match(source, /observationCache\.getEntry\(key, title\)/);
  assert.match(source, /compressElements\(/);
  assert.match(source, /OBSERVATION_COMPRESSED_MAX_CHARS = 900/);
  assert.match(source, /observationCache\.set\(key, observation/);
});
