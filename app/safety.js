const { normalizeShortcut } = require("./commands");

const blindCloseShortcuts = new Set([
  "alt+f4",
  "primary+q",
  "meta+q",
  "ctrl+alt+delete",
  "ctrl+shift+q",
]);

const protectedTarget =
  /(?:^|[^a-z0-9])(?:opensky|proskydive|t3(?:[\s_-]*code)?)(?:$|[^a-z0-9])/i;

const dangerousCommands = [
  {
    label: "rm -rf",
    pattern:
      /\brm\s+(?:-[a-z]*r[a-z]*f[a-z]*|-[a-z]*f[a-z]*r[a-z]*|(?:-[a-z]*r[a-z]*\s+|--recursive\s+)(?:-[a-z]*f[a-z]*|--force)|(?:-[a-z]*f[a-z]*\s+|--force\s+)(?:-[a-z]*r[a-z]*|--recursive))\b/i,
  },
  {
    label: "format drive",
    pattern: /\bformat(?:\.com)?\s+[a-z]:/i,
  },
  {
    label: "diskpart",
    pattern: /\bdiskpart(?:\.exe)?\b/i,
  },
  {
    label: "shutdown /",
    pattern: /\bshutdown(?:\.exe)?\s+\/[a-z]/i,
  },
  {
    label: "del /f /s",
    pattern: /\bdel(?:\.exe)?\s+(?=[^&|;\n]*\/f\b)(?=[^&|;\n]*\/s\b)/i,
  },
  {
    label: "Remove-Item -Recurse -Force",
    pattern: /\bremove-item\b(?=[^&|;\n]*-recurse\b)(?=[^&|;\n]*-force\b)/i,
  },
  {
    label: "curl | sh",
    pattern:
      /\b(?:curl|wget|iwr|invoke-webrequest)\b[^|;\n]*\|\s*(?:sudo\s+)?(?:ba|z|da|k)?sh\b/i,
  },
  {
    label: "iex",
    pattern: /\b(?:iex|invoke-expression)\b/i,
  },
  {
    label: "rd /s /q",
    pattern: /\brd\s+(?=[^&|;\n]*\/s\b)(?=[^&|;\n]*\/q\b)/i,
  },
];

function allowsDelete(context) {
  return (
    context.allowDelete === true ||
    context.confirmDelete === true ||
    context.allowDestructive === true ||
    context.confirmed === true
  );
}

function dangerousCommand(text) {
  for (const { label, pattern } of dangerousCommands) {
    if (pattern.test(text)) return label;
  }
  return "";
}

function checkStep(step, context = {}) {
  if (!step || typeof step !== "object") return { allowed: true };
  const ctx = context && typeof context === "object" ? context : {};
  const action = typeof step.action === "string" ? step.action : "";

  if (action === "press") {
    const raw = typeof step.text === "string" ? step.text : "";
    const key = normalizeShortcut(raw);
    if (blindCloseShortcuts.has(key) && ctx.allowBlindClose !== true) {
      return {
        allowed: false,
        code: "blind_close_blocked",
        reason:
          "Blocked blind shortcut (" +
          step.text +
          "). Use close_window with explicit target app name instead.",
      };
    }
    if (
      key === "shift+delete" ||
      (key === "primary+backspace" && !allowsDelete(ctx))
    ) {
      return {
        allowed: false,
        code: "delete_shortcut_blocked",
        reason:
          "Blocked destructive delete shortcut (" +
          raw +
          "). Ask the user to confirm before deleting.",
      };
    }
  }

  if (action === "type" || action === "set_text") {
    const text = typeof step.text === "string" ? step.text : "";
    const match = dangerousCommand(text);
    if (match) {
      return {
        allowed: false,
        code: "dangerous_command",
        reason:
          "Blocked dangerous command (" +
          match +
          "). Ask the user to run it manually if intended.",
      };
    }
  }

  if (
    action === "close_window" &&
    ctx.allowProtectedClose !== true &&
    ctx.confirmSelfClose !== true
  ) {
    const target = typeof step.text === "string" ? step.text.trim() : "";
    if (protectedTarget.test(target)) {
      return {
        allowed: false,
        code: "self_close_blocked",
        reason:
          "Blocked closing protected window (" +
          target +
          "). Close Opensky or T3 Code manually instead.",
      };
    }
  }

  return { allowed: true };
}

function checkSteps(steps, context = {}) {
  if (!Array.isArray(steps)) return { allowed: true };
  for (const step of steps) {
    const result = checkStep(step, context);
    if (!result.allowed) return result;
  }
  return { allowed: true };
}

module.exports = { checkStep, checkSteps };
