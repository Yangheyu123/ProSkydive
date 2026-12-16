function text(value) {
  if (value === undefined || value === null) return "";
  return String(value).replace(/\s+/g, " ").trim();
}

function foregroundPart(foreground) {
  if (!foreground) return "";
  if (typeof foreground !== "object") return text(foreground);
  return [
    foreground.process ||
      foreground.processName ||
      foreground.app ||
      foreground.name ||
      "",
    foreground.title || foreground.windowTitle || foreground.name || "",
    foreground.hwnd ?? "",
    foreground.minimized ? "min" : "",
    foreground.maximized ? "max" : "",
    foreground.visible === false ? "hidden" : "",
  ]
    .map(text)
    .join("\u0001");
}

function windowsPart(windows) {
  if (!Array.isArray(windows)) return "";
  return windows
    .map((win) => {
      if (!win) return "";
      if (typeof win !== "object") return text(win);
      return [
        win.process || win.processName || win.app || win.name || "",
        win.title || win.windowTitle || win.name || "",
        win.minimized ? "min" : "",
        win.maximized ? "max" : "",
        win.visible === false ? "hidden" : "",
      ]
        .map(text)
        .join("\u0001");
    })
    .join("\u0002");
}

function digest(value) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function screenSignature(snapshot) {
  const data =
    typeof snapshot === "string"
      ? { elementsText: snapshot }
      : snapshot && typeof snapshot === "object"
        ? snapshot
        : {};
  const parts = [
    foregroundPart(data.foreground),
    windowsPart(data.windows),
    text(data.elementsText),
  ];
  return digest(parts.join("\u0003"));
}

function screenChanged(before, after) {
  return screenSignature(before) !== screenSignature(after);
}

module.exports = { screenSignature, screenChanged };
