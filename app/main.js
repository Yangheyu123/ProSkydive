const {
  app,
  BrowserWindow,
  globalShortcut,
  dialog,
  Notification,
  ipcMain,
  screen,
  desktopCapturer,
  session,
  systemPreferences,
  safeStorage,
  clipboard,
  ClipboardItem,
  nativeImage,
  shell,
  Menu,
  Tray,
} = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: delay } = require("node:timers/promises");
const {
  languageCatalog,
  languageCode,
  languageInstructions,
  whisperLanguage,
} = require("./languages");
const { LocalCommands, folders, programs, validate } = require("./commands");
const winWindow = require("./win-window");
const uia = require("./win-uia");
const autonomy = require("./autonomy-router");
const winApps = require("./win-apps");
const browserCdp = require("./browser-cdp");
const { checkSteps } = require("./safety");
const { formatActionResult } = require("./action-result");
const {
  compressElements,
  windowKey,
  windowTitle,
  observationCache,
} = require("./observation-cache");
const { screenSignature } = require("./screen-signature");
const {
  typeIntoField,
  formatHiddenComponentHint,
} = require("./input-fallback");
const { isStopCommand } = require("./decider");
const Live = require("./realtime");
const BailianRealtime = require("./bailian-realtime");
const { BailianGuiExecutor } = require("./bailian-gui");
const { Gemini } = require("./gemini");
const LocalVision = require("./local-vision");
const MiniCPM = require("./minicpm");
const { Vercel, CustomGateway, gatewayModels } = require("./vercel");
const { ready, discover } = require("./local-services");
const { Subscription, Server } = require("./codex");
const { OpenRouter, catalog } = require("./openrouter");
const {
  applyBailianDefaults,
  availableKey,
  modelSettings,
  credentials,
  readKey,
  saveConfig,
  codexModels,
  liveModels,
  defaults,
} = require("./providers");
const { Updates } = require("./updates");
const { permissions, requestMicrophone } = require("./permissions");
const { Visibility } = require("./visibility");
const {
  pointerMode,
  movedDuringAction,
  watchMovement,
  alignWindowsPointer,
} = require("./input-guard");
const { closeLabelWorker } = require("./pointing");
const { guard: networkGuard } = require("./network-guard");
const { SpeechOutput } = require("./tts");
const {
  resolveTtsConfig,
  readTtsKey,
  ttsSettings,
  saveTtsConfig,
} = require("./tts-config");
let visibility;
const provider = () => config.provider || availableKey(config) || "chatgpt";
let auth;
async function account(login) {
  auth?.close("Sign-in cancelled.");
  const client = (auth = new Server());
  try {
    const list = async () =>
      codexModels((await client.request("model/list")).data);
    if (await client.account()) return await list();
    if (!login) return [];
    const { authUrl, loginId } = await client.request("account/login/start", {
      type: "chatgpt",
    });
    const url = new URL(authUrl);
    if (url.origin !== "https://auth.openai.com")
      throw Error("Unexpected sign-in location.");
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error("Sign-in timed out. Try again.")),
        180000,
      );
      client.onError = (message) => {
        clearTimeout(timer);
        reject(Error(message));
      };
      client.onEvent = ({ method, params }) => {
        if (method !== "account/login/completed" || params.loginId !== loginId)
          return;
        clearTimeout(timer);
        if (params.success) resolve(true);
        else reject(Error("Sign-in was cancelled."));
      };
      shell.openExternal(authUrl).catch((e) => {
        clearTimeout(timer);
        reject(e);
      });
    });
    return await list();
  } finally {
    client.close();
    if (auth === client) auth = null;
  }
}
ipcMain.handle("account", (_, login) => account(login));
const shortcuts = new LocalCommands();
const linux = process.platform === "linux";
const driver = linux ? require("./linux").linux() : require("./native");
// Keep overlay bounds and input transparency under XWayland. Hyprland handles
// actual input and capture, including native Wayland clients.
if (driver.hypr) app.commandLine.appendSwitch("ozone-platform", "x11");
const mac = process.platform === "darwin";
let bar,
  overlay,
  tray,
  live,
  voice = false,
  busy = false,
  epoch = 0,
  previous,
  escapeTime = 0,
  idleTimer,
  clearMarks;
let config = {},
  configPath,
  shortcut;
const ui = (name, data) =>
  bar && !bar.isDestroyed() && bar.webContents.send("ui", name, data);
const status = (text) => ui("status", text);
const primary = () => screen.getPrimaryDisplay();
let realtimeAudioGating = false,
  realtimeAudioGuardTimer = null,
  realtimeAudioTurn = 0,
  realtimeAudioStarted = false;
function clearRealtimeAudioGate() {
  clearTimeout(realtimeAudioGuardTimer);
  realtimeAudioGuardTimer = null;
  realtimeAudioGating = false;
  realtimeAudioStarted = false;
}
function takeoverError(message) {
  const error = Error(message);
  error.takeover = true;
  return error;
}
let uiaWarmupTimer = null;
let pendingUiaWarmup = null;
let lastUiaWarmupAt = 0;
const UIA_WARMUP_THROTTLE_MS = 1200;
function warmupUia(hwnd, processName) {
  if (!hwnd || typeof uia.warmup !== "function") return;
  try {
    Promise.resolve(uia.warmup?.(hwnd, { processName })).catch(() => {});
  } catch {}
}
function scheduleUiaWarmup(fg) {
  if (!fg?.hwnd || typeof uia.warmup !== "function") return;
  pendingUiaWarmup = { hwnd: fg.hwnd, processName: fg.process };
  const now = Date.now();
  const wait = lastUiaWarmupAt + UIA_WARMUP_THROTTLE_MS - now;
  if (wait <= 0) {
    clearTimeout(uiaWarmupTimer);
    uiaWarmupTimer = null;
    const target = pendingUiaWarmup;
    pendingUiaWarmup = null;
    lastUiaWarmupAt = now;
    warmupUia(target.hwnd, target.processName);
    return;
  }
  if (uiaWarmupTimer) return;
  uiaWarmupTimer = setTimeout(() => {
    uiaWarmupTimer = null;
    const target = pendingUiaWarmup;
    pendingUiaWarmup = null;
    if (!target || !bar || bar.isDestroyed()) return;
    lastUiaWarmupAt = Date.now();
    warmupUia(target.hwnd, target.processName);
  }, wait);
  if (uiaWarmupTimer.unref) uiaWarmupTimer.unref();
}
function isBrowserProcess(processName) {
  const lower = String(processName || "").toLowerCase();
  return (
    lower === "chrome.exe" ||
    lower === "msedge.exe" ||
    lower === "brave.exe" ||
    lower === "chromium.exe"
  );
}
let lastDomHwnd = null;
async function readBrowserDomText(fg) {
  if (!fg || !isBrowserProcess(fg.process)) return "";
  try {
    const snap = await Promise.race([
      browserCdp.snapshotDom(80),
      delay(450).then(() => null),
    ]);
    if (
      snap &&
      snap.ok &&
      Array.isArray(snap.elements) &&
      snap.elements.length
    ) {
      lastDomHwnd = fg.hwnd || null;
      return browserCdp.formatDomElements(snap, 1400);
    }
  } catch {}
  return "";
}
async function readUiaSnapshot(fg) {
  const cached = await uia.getCachedSnapshot?.(fg?.hwnd);
  if (cached) return cached;
  return Promise.race([
    uia.snapshot({
      hwnd: fg?.hwnd,
      maxNodes: 200,
      maxDepth: 14,
      processName: fg?.process,
    }),
    delay(1200).then(() => null),
  ]);
}
const OBSERVATION_MAX_CHARS = 1400;
const OBSERVATION_COMPRESSED_MAX_CHARS = 900;
const OBSERVATION_LONG_LINES = 24;
const OBSERVATION_LONG_CHARS = 700;
function observationLimit(raw) {
  if (
    raw.length > OBSERVATION_LONG_CHARS ||
    raw.split("\n").length > OBSERVATION_LONG_LINES
  )
    return OBSERVATION_COMPRESSED_MAX_CHARS;
  return OBSERVATION_MAX_CHARS;
}
function uiaSnapshotHasElements(snapshot) {
  return Boolean(
    snapshot &&
    snapshot.ok === true &&
    Array.isArray(snapshot.elements) &&
    snapshot.elements.length,
  );
}
function hiddenComponentHint(fg, snapshot) {
  if (uiaSnapshotHasElements(snapshot)) return "";
  return formatHiddenComponentHint(fg);
}
function coordinateFallbackHint(fg, snapshot) {
  return (
    hiddenComponentHint(fg, snapshot) ||
    "该控件缺少可用坐标或已失效，请重新观察并用截图 0–1000 坐标点击，或结合 OCR/视觉定位。"
  );
}
async function buildObservation({ cachedOnly = false } = {}) {
  if (process.platform !== "win32") return "";
  const fg = winWindow.foregroundWindow();
  const key = windowKey(fg);
  const title = windowTitle(fg);
  const cached = cachedOnly ? observationCache.getEntry(key, title) : null;
  if (cached) return cached.text;
  let elementsText = "";
  let source = "uia";
  let snap = null;
  if (!cachedOnly) {
    elementsText = compressElements(await readBrowserDomText(fg), {
      maxChars: OBSERVATION_MAX_CHARS,
    });
    if (elementsText) source = "dom";
  }
  if (!elementsText) {
    try {
      snap = cachedOnly
        ? await uia.getCachedSnapshot?.(fg?.hwnd)
        : await readUiaSnapshot(fg);
      if (snap && snap.ok) {
        if (fg?.hwnd && lastDomHwnd === fg.hwnd) lastDomHwnd = null;
        const uipiBlocked = Boolean(
          snap.elevated && isSelfElevated() === false,
        );
        elementsText = uia.formatElements(
          uipiBlocked ? snap : { ...snap, elevated: false },
          OBSERVATION_MAX_CHARS,
        );
      }
    } catch {}
  }
  if (!elementsText) {
    const hint = hiddenComponentHint(fg, snap);
    if (hint) elementsText = hint;
  }
  const compressed = compressElements(elementsText, {
    maxChars: observationLimit(elementsText),
  });
  const observation = formatActionResult({
    ok: true,
    steps: [],
    note: "Initial observation",
    foreground: fg,
    elementsText: compressed,
  });
  if (compressed) observationCache.set(key, observation, { title, source });
  else observationCache.invalidate(key);
  return observation;
}
const UIPI_INPUT_ACTIONS = new Set([
  "move",
  "click",
  "right_click",
  "double_click",
  "scroll",
  "press",
  "type",
  "click_element",
  "set_text",
]);
let selfElevation;
function isSelfElevated() {
  if (selfElevation !== undefined) return selfElevation;
  selfElevation = null;
  if (process.platform !== "win32") return selfElevation;
  try {
    const ffi = require("koffi");
    const kernel32 = ffi.load("kernel32.dll");
    const advapi32 = ffi.load("advapi32.dll");
    const OpenProcess = kernel32.func(
      "uintptr_t OpenProcess(uint32_t access, int inherit, uint32_t pid)",
    );
    const OpenProcessToken = advapi32.func(
      "int OpenProcessToken(uintptr_t process, uint32_t access, void *token)",
    );
    const GetTokenInformation = advapi32.func(
      "int GetTokenInformation(uintptr_t token, int infoClass, void *info, uint32_t length, void *returnLength)",
    );
    const CloseHandle = kernel32.func("int CloseHandle(uintptr_t handle)");
    const handle = OpenProcess(0x1000, 0, process.pid);
    if (!handle) return selfElevation;
    try {
      const tokenBuffer = Buffer.alloc(8);
      if (!OpenProcessToken(handle, 0x0008, tokenBuffer)) return selfElevation;
      const token = tokenBuffer.readBigUInt64LE(0);
      if (!token) return selfElevation;
      try {
        const infoBuffer = Buffer.alloc(4);
        const returnBuffer = Buffer.alloc(4);
        if (!GetTokenInformation(token, 20, infoBuffer, 4, returnBuffer))
          return selfElevation;
        selfElevation = infoBuffer.readUInt32LE(0) !== 0;
        return selfElevation;
      } finally {
        CloseHandle(token);
      }
    } finally {
      CloseHandle(handle);
    }
  } catch {
    return selfElevation;
  }
}
function finishRealtimeAudioTurn(turn) {
  if (!realtimeAudioTurn || turn !== realtimeAudioTurn) return;
  clearTimeout(realtimeAudioGuardTimer);
  realtimeAudioGuardTimer = setTimeout(() => {
    realtimeAudioGating = false;
    realtimeAudioGuardTimer = null;
  }, 450);
}
const apiKey = () => readKey(provider(), config, safeStorage);
const tts = new SpeechOutput({
  getConfig: () => resolveTtsConfig(config),
  getKey: () => readTtsKey(config, safeStorage),
  emit: (phase, payload) => ui("tts", { phase, ...payload }),
  onStateChange: (active) => {
    if (active) watchEscape();
    else if (!busy && !voice) globalShortcut.unregister("Escape");
  },
  onError: (err) => {
    if (!busy && err?.message) status("TTS · " + err.message);
  },
});
const permissionState = () =>
  permissions(process.platform, systemPreferences, driver.hypr);
const updates = new Updates({
  app,
  dialog,
  shell,
  Notification,
  busy: () => busy || voice,
  beforeRestart: () => stop(),
  progress: (text) => {
    if (tray && !tray.isDestroyed())
      tray.setToolTip(text || (voice ? listeningTip() : "ProSkydive"));
    ui("updateProgress", text);
  },
});
ipcMain.handle("checkUpdates", () => updates.check());
// Like update checks, pointer tolerance is available without a provider.
ipcMain.handle("pointerMode", (_, mode) => {
  if (mode !== pointerMode(mode)) throw Error("Unknown pointer tolerance.");
  const next = { ...config, pointerMode: mode };
  fs.writeFileSync(configPath, JSON.stringify(next), { mode: 0o600 });
  config = next;
});
ipcMain.handle("automaticUpdates", (_, enabled) => {
  const next = { ...config, automaticUpdates: enabled === true };
  fs.writeFileSync(configPath, JSON.stringify(next), { mode: 0o600 });
  config = next;
  updates.schedule(next.automaticUpdates);
});
function settings() {
  return {
    version: app.getVersion(),
    packaged: app.isPackaged,
    automaticUpdates: !!config.automaticUpdates,
    provider: provider(),
    fallbackProvider: availableKey(config) || "gemini",
    defaults,
    models: modelSettings(config),
    liveModels,
    credentials: credentials(config),
    customBaseUrl: config.customBaseUrl || "",
    language: languageCode(config.language),
    languages: languageCatalog(),
    preferences: config.preferences || "",
    slow: !!config.slow,
    pointerMode: pointerMode(config.pointerMode),
    speed: config.speed || "",
    shortcut,
    autoListen: !!config.autoListen,
    localVoice: !!config.localVoice,
    onboarded: !!config.onboarded,
    platform: process.platform,
    hypr: !!driver.hypr,
    permissions: permissionState(),
    speech: ttsSettings(config),
  };
}
ipcMain.handle("gatewayModels", async (_, id) => {
  const [models, speech] = await Promise.all([
    id === "vercel" ? gatewayModels().catch(() => []) : [],
    ready("whisper").then(
      () => true,
      () => false,
    ),
  ]);
  return { models, speech };
});
let routerList;
ipcMain.handle("routerModels", async () => {
  routerList = await catalog();
  return routerList;
});
const openMicrophone = () =>
  shell.openExternal(
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  );
ipcMain.handle("permissions", async (_, action) => {
  if (action === "input" && mac) {
    systemPreferences.isTrustedAccessibilityClient(true);
    if (!systemPreferences.isTrustedAccessibilityClient(false))
      shell.openExternal(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
      );
  }
  if (action === "screen" && mac)
    shell.openExternal(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
    );
  if (action === "mic" && mac)
    await requestMicrophone(systemPreferences, openMicrophone);
  if (action === "mic" && process.platform === "win32")
    shell.openExternal("ms-settings:privacy-microphone");
  if (action === "help" && linux)
    shell.openExternal(
      "https://github.com/saadkamal/opensky/blob/main/docs/linux.md",
    );
  return permissionState();
});
ipcMain.handle("testScreen", async () => {
  if (driver.hypr) {
    const output = await driver.monitor();
    if (!(await driver.screenshot(output.name)).length)
      throw Error("No screen image from grim.");
    return true;
  }
  return false;
});
function position(height) {
  const a = primary().workArea;
  bar.setBounds({
    x: Math.round(a.x + (a.width - 480) / 2),
    y: a.y + 12,
    width: 480,
    height,
  });
}
function show() {
  if (!bar || bar.isDestroyed()) return;
  if (visibility) visibility.parked = false;
  if (!bar.isFocused()) previous = driver.active?.();
  bar.show();
  bar.focus();
  ui("focus");
}
async function release() {
  if (!bar || bar.isDestroyed() || !bar.isFocused()) return;
  if (driver.hypr) {
    await driver.release();
    return;
  }
  if (linux) {
    bar.hide();
    bar.showInactive();
    return;
  }
  bar.blur();
  if (previous) driver.focus?.(previous);
}
function watchEscape() {
  if (!globalShortcut.isRegistered("Escape"))
    globalShortcut.register("Escape", () => {
      const now = Date.now();
      if (now - escapeTime < 1000) {
        stop();
        bar.hide();
      } else {
        stop();
        watchEscape();
        setTimeout(() => {
          if (!busy && !voice && !tts.active)
            globalShortcut.unregister("Escape");
        }, 1050);
        status("Paused · Esc again to close");
      }
      escapeTime = now;
    });
}
function cancel() {
  tts.stop();
  if (realtimeAudioStarted || realtimeAudioGating)
    ui("tts", { phase: "stop", turn: realtimeAudioTurn });
  clearRealtimeAudioGate();
  disarm();
  epoch++;
  ui("cancel");
  if (!overlay.isDestroyed()) {
    overlay.hide();
    overlay.webContents.send("clear");
  }
}
function stop(message = "") {
  shortcuts.reset();
  clearTimeout(idleTimer);
  cancel();
  live?.close();
  live = null;
  voice = busy = false;
  visibility?.restore();
  tray?.setToolTip("ProSkydive");
  globalShortcut.unregister("Escape");
  ui("reset");
  status(message);
}
function listeningTip() {
  return liveModels[provider()] || provider() === "minicpm"
    ? "ProSkydive · 共享屏幕和麦克风"
    : "ProSkydive · 聆听中";
}
function finish(message, { speak = false } = {}) {
  visibility?.restore();
  tray?.setToolTip(voice ? listeningTip() : "ProSkydive");
  disarm();
  busy = false;
  status(message);
  ui("busy", false);
  if (speak && message) tts.finish(message);
  if (!voice) {
    if (!tts.active) globalShortcut.unregister("Escape");
    ui("release");
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      live?.close();
      live = null;
    }, 90000);
  }
}
// Only monitor physical input while a model is deciding what to do.
const cursor = () =>
  driver.hypr ? driver.cursor() : screen.getCursorScreenPoint();
let monitor;
function disarm() {
  clearInterval(monitor);
  monitor = null;
}
function arm() {
  disarm();
  const moved = watchMovement(config.pointerMode);
  let reading = false;
  const id = (monitor = setInterval(
    async () => {
      if (reading) return;
      reading = true;
      let current;
      try {
        current = await cursor();
      } catch (e) {
        if (id === monitor) stop(e.message);
        return;
      } finally {
        reading = false;
      }
      if (id !== monitor) return;
      if (bar.isDestroyed()) return disarm();
      if (moved(current) || driver.typing() || bar.isFocused()) {
        live?.interrupt();
        finish("Paused · You took control");
      }
    },
    driver.hypr ? 140 : 45,
  ));
}
let requestId = 0;
const requests = new Map();
ipcMain.on("result", (_, id, value, error) => requests.get(id)?.(value, error));
function frameMaxDim() {
  const value = Number(process.env.OPENSKY_FRAME_MAX_DIM);
  return Number.isFinite(value) && value > 0 ? Math.round(value) : 1200;
}
function frameQuality() {
  const value = Number(process.env.OPENSKY_FRAME_QUALITY);
  if (!Number.isFinite(value) || value <= 0) return 0.68;
  return Math.min(1, value > 1 ? value / 100 : value);
}
async function media(kind, arg) {
  if (driver.hypr && kind !== "record") {
    const output = await driver.monitor();
    let img = nativeImage.createFromBuffer(
      await driver.screenshot(output.name),
    );
    if (img.isEmpty()) throw Error("No screen image from grim.");
    const { width, height } = img.getSize();
    if (kind === "crop") {
      const x = Math.floor((width * arg.x) / 1000),
        y = Math.floor((height * arg.y) / 1000);
      return img
        .crop({
          x,
          y,
          width: Math.max(1, Math.floor((width * arg.w) / 1000)),
          height: Math.max(1, Math.floor((height * arg.h) / 1000)),
        })
        .toDataURL();
    }
    const maxDim = frameMaxDim();
    if (Math.max(width, height) > maxDim)
      img = img.resize(
        width >= height ? { width: maxDim } : { height: maxDim },
      );
    return (
      "data:image/jpeg;base64," +
      img.toJPEG(Math.round(frameQuality() * 100)).toString("base64")
    );
  }
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    const timer = setTimeout(
      () => requests.get(id)?.(null, "Screen capture timed out."),
      25000,
    );
    requests.set(id, (value, error) => {
      clearTimeout(timer);
      requests.delete(id);
      if (error) reject(Error(error));
      else resolve(value);
    });
    ui("media", { id, kind, arg });
  });
}
function mark(s) {
  if (!overlay || overlay.isDestroyed()) return;
  if (!overlay.isVisible()) overlay.setBounds(primary().bounds);
  overlay.showInactive();
  overlay.webContents.send("mark", s);
  clearTimeout(clearMarks);
  clearMarks = setTimeout(() => {
    if (!overlay || overlay.isDestroyed()) return;
    overlay.hide();
    overlay.webContents.send("clear");
  }, 7000);
}
function resolveWindowsExe(target) {
  const lower = target.toLowerCase();
  const known = {
    "chrome.exe": [["Google", "Chrome", "Application", "chrome.exe"]],
    "msedge.exe": [["Microsoft", "Edge", "Application", "msedge.exe"]],
    "wechat.exe": [
      ["Tencent", "Weixin", "Weixin.exe"],
      ["Tencent", "WeChat", "WeChat.exe"],
      ["Weixin", "Weixin.exe"],
      ["WeChat", "WeChat.exe"],
    ],
    "qq.exe": [
      ["Tencent", "QQNT", "QQ.exe"],
      ["Tencent", "QQ", "Bin", "QQ.exe"],
    ],
    "code.exe": [
      ["Programs", "Microsoft VS Code", "Code.exe"],
      ["Microsoft VS Code", "Code.exe"],
    ],
    "feishu.exe": [
      ["Feishu", "Feishu.exe"],
      ["Lark", "Lark.exe"],
    ],
    "dingtalklauncher.exe": [["DingDing", "DingtalkLauncher.exe"]],
    "cloudmusic.exe": [["NetEase", "CloudMusic", "cloudmusic.exe"]],
    "wps.exe": [
      ["Kingsoft", "WPS Office", "ksolaunch.exe"],
      ["WPS Office", "ksolaunch.exe"],
    ],
  };
  const patterns = known[lower];
  if (!patterns) return target;
  const roots = [
    process.env.ProgramFiles || "C:\\Program Files",
    process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
    process.env.LOCALAPPDATA || "",
    "D:\\Program Files",
    "D:\\Program Files (x86)",
  ].filter(Boolean);
  for (const sub of patterns) {
    for (const root of roots) {
      const full = path.join(root, ...sub);
      if (fs.existsSync(full)) return full;
    }
  }
  return null;
}
function spawnDetached(exe, args = []) {
  return new Promise((resolve, reject) => {
    const child = require("node:child_process").spawn(exe, args, {
      detached: true,
      stdio: "ignore",
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
async function openProgram(name) {
  if (folders.includes(name)) {
    const error = await shell.openPath(app.getPath(name));
    if (error) throw Error("Could not open the " + name + " folder.");
    return;
  }
  if (linux) return driver.launch(name);
  const entry = programs[name];
  if (mac) {
    if (!entry) throw Error("Unsupported app: " + name);
    await promisify(execFile)("/usr/bin/open", ["-a", entry[0]]);
    return;
  }
  if (name === "browser" || name === "chrome" || name === "edge") {
    const browserExe =
      name === "edge"
        ? resolveWindowsExe("msedge.exe") || resolveWindowsExe("chrome.exe")
        : resolveWindowsExe("chrome.exe") || resolveWindowsExe("msedge.exe");
    if (!browserExe) {
      if (name === "browser") {
        await shell.openExternal("https://www.bing.com");
        return;
      }
      throw Error("Could not find " + (entry ? entry[1] : name));
    }
    const existingCdp = await browserCdp.discoverEndpoint().catch(() => null);
    const args = existingCdp
      ? ["--start-maximized"]
      : browserCdp.managedBrowserArgs(
          9222,
          path.join(app.getPath("userData"), "browser-profile"),
        );
    if (name === "browser" && entry) args.push(entry[1]);
    await spawnDetached(browserExe, args);
    return;
  }
  if (entry) {
    const target = entry[1];
    if (target.endsWith(".exe")) {
      const resolved = resolveWindowsExe(target);
      if (resolved) {
        await spawnDetached(resolved, []);
        return;
      }
    } else {
      await shell.openExternal(target);
      return;
    }
  }
  const launched = await winApps.launchInstalledApp(name, {
    openPath: (p) => shell.openPath(p),
  });
  if (!launched.ok) {
    throw Error(launched.error || "Could not open " + name);
  }
}
async function act(steps, localOnly = false) {
  const token = epoch;
  disarm();
  // The command may have just been typed or clicked in the bar. Release our
  // own focus first and let Windows settle before sampling the pointer, or
  // the takeover check rejects every immediate action as "You took control".
  await release();
  if (process.platform === "win32") await delay(35);
  if (token !== epoch) throw takeoverError("Cancelled");
  if (!localOnly) shortcuts.reset();
  const validated = validate(steps);
  const gate = checkSteps(validated);
  if (!gate.allowed) {
    status("已拦截高危操作");
    return formatActionResult({
      ok: false,
      steps: validated,
      error: gate.reason,
      foreground:
        process.platform === "win32" ? winWindow.foregroundWindow() : null,
    });
  }
  if (
    process.platform === "win32" &&
    validated.some((s) => UIPI_INPUT_ACTIONS.has(s.action))
  ) {
    const fg = winWindow.foregroundWindow();
    if (fg?.elevated) {
      const selfElevated = isSelfElevated();
      if (selfElevated === false) {
        status("当前窗口为管理员权限（UIPI），需手动操作");
        return formatActionResult({
          ok: false,
          steps: validated,
          error:
            "elevated_window_uipi: 当前窗口为管理员权限（UIPI），需手动操作",
          foreground: fg,
          windows: winWindow.listWindows(),
        });
      }
      if (selfElevated == null)
        status("当前窗口为管理员权限（UIPI），可能需手动操作");
    }
  }
  let beforeScreen;
  if (process.platform === "win32" && !localOnly) {
    const beforeFg = winWindow.foregroundWindow();
    let beforeElements = "";
    try {
      const snap = await uia.getCachedSnapshot?.(beforeFg?.hwnd);
      if (snap?.ok) {
        const uipiBlocked = Boolean(
          beforeFg?.elevated && isSelfElevated() === false,
        );
        beforeElements = uia.formatElements(
          uipiBlocked ? snap : { ...snap, elevated: false },
          1400,
        );
      }
    } catch {}
    beforeScreen = screenSignature({
      foreground: beforeFg,
      elementsText: beforeElements,
    });
  }
  const bounds = driver.hypr ? await driver.monitor() : primary().bounds;
  const mode = pointerMode(config.pointerMode);
  let last = await cursor(),
    result = "",
    listedWindows;
  const check = async () => {
    const current = await cursor();
    if (token !== epoch) throw takeoverError("Cancelled");
    if (
      movedDuringAction(mode, last, current) ||
      bar.isFocused() ||
      driver.typing()
    )
      throw takeoverError("Paused · You took control");
    return current;
  };
  const clickNorm = async (norm) => {
    const nx = norm.x + norm.w / 2;
    const ny = norm.y + norm.h / 2;
    const p = {
      x:
        bounds.x +
        Math.min(
          bounds.width - 1,
          Math.max(0, Math.round((nx * bounds.width) / 1000)),
        ),
      y:
        bounds.y +
        Math.min(
          bounds.height - 1,
          Math.max(0, Math.round((ny * bounds.height) / 1000)),
        ),
    };
    const start = last;
    const frames = config.slow ? 16 : 1;
    for (let i = 1; i <= frames; i++) {
      await check();
      last = {
        x: Math.round(start.x + ((p.x - start.x) * i) / frames),
        y: Math.round(start.y + ((p.y - start.y) * i) / frames),
      };
      await driver.move(
        mac || driver.hypr ? last : screen.dipToScreenPoint(last),
      );
      if (frames > 1) await delay(12);
    }
    await delay(15);
    let observed = await check();
    if (visibility.park(last)) {
      await delay(35);
      observed = await check();
    }
    if (process.platform === "win32")
      alignWindowsPointer(last, observed, screen, driver.move);
    await driver.click(last, "left", 1);
  };
  for (const s of validated) {
    const a = s.action;
    if (token !== epoch) throw takeoverError("Cancelled");
    const pointerInput = [
      "click",
      "right_click",
      "double_click",
      "scroll",
    ].includes(a);
    let observed;
    if (!["label", "line", "box", "open", "navigate", "record"].includes(a))
      observed = await check();
    status(a.replaceAll("_", " ") + "…");
    if (["label", "box", "line"].includes(a)) {
      mark(s);
      continue;
    }
    if (a === "list_windows") {
      if (process.platform === "win32") listedWindows = winWindow.listWindows();
      continue;
    }
    if (
      [
        "focus_window",
        "maximize_window",
        "minimize_window",
        "close_window",
      ].includes(a)
    ) {
      if (process.platform === "win32") {
        const run = {
          focus_window: winWindow.focusWindow,
          maximize_window: winWindow.maximizeWindow,
          minimize_window: winWindow.minimizeWindow,
          close_window: winWindow.closeWindow,
        }[a];
        const res = await run(s.text);
        if (!res || res.ok === false) {
          return formatActionResult({
            ok: false,
            steps: validated,
            error: res?.error || "Window action failed",
            foreground: winWindow.foregroundWindow(),
            windows: winWindow.listWindows(),
          });
        }
      }
      if (!localOnly) await delay(config.slow ? 250 : 55);
      continue;
    }
    if (a === "click_element") {
      if (process.platform === "win32") {
        const currentFg = winWindow.foregroundWindow();
        if (
          isBrowserProcess(currentFg?.process) &&
          currentFg?.hwnd &&
          lastDomHwnd === currentFg.hwnd
        ) {
          const domRes = await browserCdp.clickDom(s.element);
          if (domRes && domRes.ok) {
            if (!localOnly) await delay(config.slow ? 250 : 55);
            continue;
          }
        }
        const res = await uia.invoke({
          hwnd: currentFg?.hwnd,
          element: s.element,
        });
        if (!res || res.ok === false) {
          let snap = null;
          try {
            snap = await readUiaSnapshot(currentFg);
          } catch {}
          const snapEl = Array.isArray(snap?.elements)
            ? snap.elements.find((el) => el && el.id === s.element)
            : null;
          const norm = snapEl?.norm || res?.norm;
          const hint = coordinateFallbackHint(currentFg, snap);
          if (norm) {
            try {
              await clickNorm(norm);
              mark({
                action: "box",
                x: norm.x,
                y: norm.y,
                w: norm.w,
                h: norm.h,
                text: "#" + s.element,
              });
              if (!localOnly) await delay(config.slow ? 250 : 55);
              continue;
            } catch (error) {
              if (error?.takeover) throw error;
              return formatActionResult({
                ok: false,
                steps: validated,
                error:
                  (res?.error || "Element action failed") +
                  ": " +
                  (error?.message || error) +
                  " · " +
                  hint,
                foreground: winWindow.foregroundWindow(),
                windows: winWindow.listWindows(),
              });
            }
          }
          return formatActionResult({
            ok: false,
            steps: validated,
            error: (res?.error || "Element action failed") + " · " + hint,
            foreground: winWindow.foregroundWindow(),
            windows: winWindow.listWindows(),
          });
        }
        if (res.norm) {
          mark({
            action: "box",
            x: res.norm.x,
            y: res.norm.y,
            w: res.norm.w,
            h: res.norm.h,
            text: "#" + s.element,
          });
        }
        if (res.fallback === "click" && res.norm) await clickNorm(res.norm);
      }
      if (!localOnly) await delay(config.slow ? 250 : 55);
      continue;
    }
    if (a === "set_text") {
      if (process.platform === "win32") {
        const currentFg = winWindow.foregroundWindow();
        if (
          isBrowserProcess(currentFg?.process) &&
          currentFg?.hwnd &&
          lastDomHwnd === currentFg.hwnd
        ) {
          const domRes = await browserCdp.typeDom(s.element, s.text, false);
          if (domRes && domRes.ok) {
            if (!localOnly) await delay(config.slow ? 250 : 55);
            continue;
          }
        }
        let snap = null;
        try {
          snap = await readUiaSnapshot(currentFg);
        } catch {}
        const snapEl = Array.isArray(snap?.elements)
          ? snap.elements.find((el) => el && el.id === s.element)
          : null;
        const element = snapEl
          ? { ...snapEl }
          : { id: s.element, role: "", name: "", patterns: [] };
        const readValue = async () => {
          try {
            const fresh = await Promise.race([
              uia.snapshot({
                hwnd: currentFg?.hwnd,
                maxNodes: 200,
                maxDepth: 14,
                processName: currentFg?.process,
              }),
              delay(1200).then(() => null),
            ]);
            if (!fresh || fresh.ok !== true || !Array.isArray(fresh.elements)) {
              return null;
            }
            let match = null;
            if (snapEl) {
              match = fresh.elements.find(
                (el) =>
                  el &&
                  el.id === snapEl.id &&
                  el.role === snapEl.role &&
                  el.name === snapEl.name,
              );
              if (!match) {
                match = fresh.elements.find((el) => {
                  if (
                    !el ||
                    el.role !== snapEl.role ||
                    el.name !== snapEl.name ||
                    el.automationId !== snapEl.automationId
                  ) {
                    return false;
                  }
                  if (!el.norm || !snapEl.norm) return false;
                  return (
                    Math.abs(el.norm.x - snapEl.norm.x) <= 25 &&
                    Math.abs(el.norm.y - snapEl.norm.y) <= 25 &&
                    Math.abs(el.norm.w - snapEl.norm.w) <= 25 &&
                    Math.abs(el.norm.h - snapEl.norm.h) <= 25
                  );
                });
              }
            } else {
              match = fresh.elements.find((el) => el && el.id === s.element);
            }
            return match && typeof match.value === "string"
              ? match.value
              : null;
          } catch {
            return null;
          }
        };
        const typed = await typeIntoField({
          text: s.text,
          element,
          processName: currentFg?.process,
          clickElement: async (norm) => {
            await clickNorm(norm);
          },
          setValue: async (text) => {
            const res = await uia.setValue({
              hwnd: currentFg?.hwnd,
              element: s.element,
              text,
            });
            if (res?.ok === true && !res.fallback) return { ok: true };
            if (res?.norm) element.norm = res.norm;
            return {
              ok: false,
              error: res?.error || res?.fallback || "setValue_failed",
            };
          },
          typeText: async (chunk) => {
            await check();
            await driver.type(chunk);
          },
          pressKey: async (chord) => {
            await check();
            await driver.press(chord);
          },
          readValue,
          delay,
        });
        if (!typed.ok) {
          const hint = coordinateFallbackHint(currentFg, snap);
          return formatActionResult({
            ok: false,
            steps: validated,
            error: (typed.error || "Element action failed") + " · " + hint,
            foreground: winWindow.foregroundWindow(),
            windows: winWindow.listWindows(),
          });
        }
        if (element.norm) {
          mark({
            action: "box",
            x: element.norm.x,
            y: element.norm.y,
            w: element.norm.w,
            h: element.norm.h,
            text: "#" + s.element,
          });
        }
      }
      if (!localOnly) await delay(config.slow ? 250 : 55);
      continue;
    }
    if (a === "copy_region") {
      const data = await media("crop", s);
      await check();
      const prefix = "data:image/png;base64,";
      if (!data.startsWith(prefix)) throw Error("Expected a PNG screenshot");
      const image = new Blob(
        [Buffer.from(data.slice(prefix.length), "base64")],
        {
          type: "image/png",
        },
      );
      await clipboard.write([new ClipboardItem({ "image/png": image })]);
      result = "Screenshot copied";
      continue;
    }
    if (a === "record") {
      const data = await media("record", s.seconds);
      if (token !== epoch) return;
      const file = path.join(
        app.getPath("videos"),
        "Opensky-" + Date.now() + ".webm",
      );
      await fs.promises.writeFile(file, Buffer.from(data));
      result = "Saved " + file;
      continue;
    }
    if (a === "open") {
      await openProgram(s.text);
      if (!localOnly) {
        if (process.platform === "win32")
          await winWindow.waitForWindow(s.text, 2500);
        else await delay(220);
      }
      continue;
    }
    if (a === "navigate") {
      const nav = await browserCdp.navigate(s.text);
      if (!nav || !nav.ok) {
        await shell.openExternal(s.text);
      }
      if (!localOnly) await delay(config.slow ? 350 : 220);
      continue;
    }
    if (a === "wait") {
      await delay(400);
      continue;
    }
    if (mac && !systemPreferences.isTrustedAccessibilityClient(false))
      throw Error("Allow Accessibility in Settings to control apps.");
    if (s.x != null && (a === "move" || pointerInput)) {
      const p = {
        x:
          bounds.x +
          Math.min(bounds.width - 1, Math.round((s.x * bounds.width) / 1000)),
        y:
          bounds.y +
          Math.min(bounds.height - 1, Math.round((s.y * bounds.height) / 1000)),
      };
      const start = last;
      const frames = config.slow ? 16 : 1;
      for (let i = 1; i <= frames; i++) {
        await check();
        last = {
          x: Math.round(start.x + ((p.x - start.x) * i) / frames),
          y: Math.round(start.y + ((p.y - start.y) * i) / frames),
        };
        await driver.move(
          mac || driver.hypr ? last : screen.dipToScreenPoint(last),
        );
        if (frames > 1) await delay(12);
      }
      if (a.includes("click")) await delay(15);
      if (
        a.includes("click") ||
        (a === "scroll" && process.platform === "win32")
      )
        observed = await check();
    }
    if (pointerInput) {
      if (visibility.park(last)) {
        await delay(35);
        observed = await check();
      }
      if (process.platform === "win32")
        alignWindowsPointer(last, observed, screen, driver.move);
    }
    if (a.includes("click")) {
      await driver.click(
        last,
        a === "right_click" ? "right" : "left",
        a === "double_click" ? 2 : 1,
      );
    }
    if (a === "scroll") await driver.scroll(s.dy);
    if (a === "press") {
      // Otherwise our global stop shortcut intercepts Escape before it
      // reaches the active app (e.g. leaving a text box in Excalidraw).
      const sendEscape =
        s.text.trim().toLowerCase() === "escape" &&
        globalShortcut.isRegistered("Escape");
      if (sendEscape) globalShortcut.unregister("Escape");
      try {
        await driver.press(s.text);
      } finally {
        if (sendEscape && token === epoch && (busy || voice)) watchEscape();
      }
    }
    if (a === "type") {
      for (const chunk of linux ? [s.text] : s.text.match(/.{1,60}/gsu)) {
        await check();
        await driver.type(chunk);
        await delay(12);
      }
    }
    if (!localOnly) await delay(config.slow ? 250 : 55);
  }
  if (process.platform !== "win32") return result || "";
  const foreground = winWindow.foregroundWindow();
  const uipiBlocked = Boolean(
    foreground?.elevated && isSelfElevated() === false,
  );
  if (uipiBlocked) status("当前窗口为管理员权限（UIPI），需手动操作");
  uia.invalidateCache?.(foreground?.hwnd);
  if (localOnly) {
    warmupUia(foreground?.hwnd, foreground?.process);
    return result || "";
  }
  let elementsText = compressElements(await readBrowserDomText(foreground), {
    maxChars: OBSERVATION_MAX_CHARS,
  });
  let finalSnap = null;
  if (!elementsText) {
    try {
      finalSnap = await readUiaSnapshot(foreground);
      if (finalSnap) {
        if (foreground?.hwnd && lastDomHwnd === foreground.hwnd)
          lastDomHwnd = null;
        elementsText = uia.formatElements(
          uipiBlocked ? finalSnap : { ...finalSnap, elevated: false },
          OBSERVATION_MAX_CHARS,
        );
      }
    } catch {
      elementsText = "";
    }
  }
  if (!elementsText) {
    const hint = hiddenComponentHint(foreground, finalSnap);
    if (hint) elementsText = hint;
  }
  elementsText = compressElements(elementsText, {
    maxChars: observationLimit(elementsText),
  });
  observationCache.invalidate(windowKey(foreground));
  warmupUia(foreground?.hwnd, foreground?.process);
  const changed =
    beforeScreen === undefined
      ? undefined
      : screenSignature({ foreground, elementsText }) !== beforeScreen;
  return formatActionResult({
    ok: true,
    steps: validated,
    note: result,
    foreground,
    windows: listedWindows,
    elementsText,
    changed,
  });
}
function configured() {
  return Boolean(config.provider || availableKey(config));
}
function connect() {
  if (!configured())
    throw Error(
      "Choose a connection in Settings and save before sharing your screen.",
    );
  clearTimeout(idleTimer);
  if (live) return live;
  const mode = provider();
  const key = apiKey();
  if (mode === "vercel" && !key)
    throw Error("Add your Vercel AI Gateway API key in Settings.");
  if (mode === "openrouter" && !key)
    throw Error("Add your OpenRouter API key in Settings.");
  if (mode === "api" && !key)
    throw Error(
      "Add an OpenAI API key in Settings for voice and screen requests.",
    );
  if (mode === "bailian" && !key)
    throw Error("请先填写阿里云百炼 API Key 或使用 bailian CLI 登录。");
  const Client = {
    bailian: BailianRealtime,
    chatgpt: Subscription,
    api: Live,
    gemini: Gemini,
    routerlive: Gemini,
    ollama: LocalVision,
    studio: LocalVision,
    minicpm: MiniCPM,
    openrouter: OpenRouter,
    vercel: Vercel,
    custom: CustomGateway,
  }[mode];
  let settled;
  function prepare() {
    if (visibility.park()) {
      tray.setToolTip(voice ? listeningTip() : "ProSkydive · 执行中");
      settled = delay(55);
    }
  }
  const nativeAudioCallbacks =
    mode === "bailian" || mode === "gemini" || mode === "routerlive"
      ? {
          onAudio: (chunk) => {
            clearTimeout(realtimeAudioGuardTimer);
            realtimeAudioGating = true;
            realtimeAudioGuardTimer = setTimeout(() => {
              realtimeAudioGating = false;
              realtimeAudioGuardTimer = null;
            }, 15000);
            if (!realtimeAudioStarted) {
              realtimeAudioStarted = true;
              realtimeAudioTurn += 1;
              ui("tts", {
                phase: "start",
                turn: realtimeAudioTurn,
                sampleRate: 24000,
              });
            }
            ui("tts", { phase: "audio", turn: realtimeAudioTurn, chunk });
          },
          onAudioDone: () => {
            if (realtimeAudioStarted) {
              ui("tts", { phase: "end", turn: realtimeAudioTurn });
              realtimeAudioStarted = false;
            }
          },
        }
      : {};
  return (live = new Client(key, {
    prepare: () => {},
    provider: mode,
    model: modelSettings(config)[mode],
    resolveProxy: (url) => session.defaultSession.resolveProxy(url),
    ...(mode === "custom" ? { baseUrl: config.customBaseUrl } : {}),
    ...(mode === "gemini" || mode === "routerlive" || mode === "api"
      ? {
          observe: () => buildObservation({ cachedOnly: true }),
        }
      : {}),
    ...(mode === "bailian"
      ? {
          region: resolveTtsConfig(config).region,
          workspaceId: resolveTtsConfig(config).workspaceId,
          onInputTranscript: (heard) => heard && status("听到：" + heard),
          runTask: (goal, signal) => {
            const gui = new BailianGuiExecutor({
              apiKey: key,
              baseUrl: config.customBaseUrl,
              model: "qwen3-vl-plus",
              fallbackModel: "gui-plus",
            });
            return gui.run(goal, {
              frame: () => media("frame"),
              act,
              observe: () => buildObservation({ cachedOnly: false }),
              status,
              signal,
            });
          },
        }
      : {}),
    ...nativeAudioCallbacks,
    speed: config.speed,
    selected: (model) => ui("model", model),
    audioEnabled: !!config.routerAudio,
    localVoice: mode === "chatgpt" && !!config.localVoice,
    language: languageCode(config.language),
    preferences: [languageInstructions(config.language), config.preferences]
      .filter(Boolean)
      .join("\n"),
    cancel,
    shortcuts,
    act,
    done: (message, options = {}) =>
      finish(message, {
        speak:
          !options?.silent &&
          mode !== "minicpm" &&
          mode !== "bailian" &&
          mode !== "gemini" &&
          mode !== "routerlive",
      }),
    preview: () => visibility?.restore(),
    error: (message) => {
      stop(message);
      if (
        mode === "chatgpt" &&
        /Sign in with ChatGPT|available ChatGPT vision model|Codex CLI/.test(
          message,
        )
      )
        ui("reconnect");
    },
    status: (text) => {
      busy = true;
      ui("busy", true);
      watchEscape();
      status(text);
    },
    frame: async (background = false) => {
      const token = epoch;
      // Keep the sharing indicator and Stop button visible between commands.
      if (background !== true) prepare();
      await settled;
      if (token !== epoch) return "";
      return media("frame");
    },
    arm: mode === "bailian" ? () => {} : arm,
  }));
}
ipcMain.handle("settings", settings);
ipcMain.handle("networkDiagnose", async () => {
  const mode = provider();
  const key = mode === "gemini" ? apiKey() : "";
  return networkGuard.diagnose({
    targetUrl:
      mode === "routerlive"
        ? "wss://openrouter.ai/api/alpha/realtime"
        : "wss://generativelanguage.googleapis.com/ws",
    resolveProxy: (url) => session.defaultSession.resolveProxy(url),
    apiKey: key || undefined,
    direct: mode === "gemini" && !!key,
  });
});
ipcMain.handle("localModels", (_, id) => discover(id));
ipcMain.handle("localGuide", () =>
  shell.openExternal(
    "https://github.com/saadkamal/opensky/blob/main/docs/local.md",
  ),
);
ipcMain.handle("getKey", (_, id) => {
  if (id === "vercel")
    return shell.openExternal(
      "https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys&title=AI+Gateway+API+Keys",
    );
  if (id === "gemini")
    return shell.openExternal("https://aistudio.google.com/apikey");
  if (id === "routerlive" || id === "openrouter")
    return shell.openExternal("https://openrouter.ai/settings/keys");
  if (id === "api")
    return shell.openExternal("https://platform.openai.com/api-keys");
});
ipcMain.handle("save", (_, prefs) => {
  let next = saveConfig(config, prefs, safeStorage);
  if (prefs.speech) next = saveTtsConfig(next, prefs.speech, safeStorage);
  if (prefs.provider === "openrouter") {
    const entry = routerList?.find((m) => m.id === prefs.model);
    next.routerAudio = entry?.audio ?? prefs.model === defaults.openrouter;
    if (!next.routerAudio) next.autoListen = false;
  }
  fs.writeFileSync(configPath, JSON.stringify(next), { mode: 0o600 });
  config = next;
  stop();
  return settings();
});
ipcMain.handle("testSpeech", async (_, draft = {}) => {
  const previewConfig = saveTtsConfig(
    config,
    { ...draft, enabled: true },
    safeStorage,
  );
  const key = readTtsKey(previewConfig, safeStorage);
  if (!key)
    throw Error("Add a Bailian API key or log in with bailian CLI first.");
  const resolved = resolveTtsConfig(previewConfig);
  const sample = new SpeechOutput({
    getConfig: () => ({ ...resolved, enabled: true }),
    getKey: () => key,
    emit: (phase, payload) => ui("tts", { phase, ...payload }),
    onError: (err) => {
      if (err?.message) status("TTS · " + err.message);
    },
  });
  tts.stop();
  sample.beginTurn();
  sample.finish("你好，阿里云百炼语音播报已经准备就绪。");
  return true;
});
ipcMain.on("ttsEnded", (_, turn) => {
  tts.onPlaybackEnded(turn);
  finishRealtimeAudioTurn(turn);
});
ipcMain.on("resize", (_, h) => {
  if (bar.isDestroyed()) return;
  const height = Math.max(82, Math.min(670, Math.ceil(h)));
  const bounds = bar.getBounds();
  const area = screen.getDisplayMatching(bounds).workArea;
  const y = Math.max(area.y, Math.min(bounds.y, area.y + area.height - height));
  if (bounds.height !== height || bounds.y !== y)
    bar.setBounds({ ...bounds, y, width: 480, height });
});
ipcMain.on("stop", () => stop());
ipcMain.on("hide", () => {
  stop();
  bar.hide();
});
ipcMain.on("audio", (_, bytes) => {
  if (voice && !tts.gating() && !realtimeAudioGating) live?.audio(bytes);
});
ipcMain.handle("voice", async (_, automatic = false) => {
  tts.stop();
  const requested = epoch;
  if (
    (["studio", "ollama", "vercel", "custom"].includes(provider()) ||
      (provider() === "chatgpt" && config.localVoice)) &&
    !whisperLanguage(config.language)
  )
    throw Error(
      "Whisper cannot transcribe this language. Use text or change your connection or language.",
    );
  if (provider() === "api" && !apiKey())
    throw Error("Add an OpenAI API key in Settings first.");
  if (mac)
    await requestMicrophone(
      systemPreferences,
      automatic ? null : openMicrophone,
    );
  if (requested !== epoch) return;
  let client;
  try {
    client = connect();
  } catch (e) {
    if (provider() === "chatgpt") ui("reconnect");
    throw e;
  }
  if (requested !== epoch) return;
  if (client.voiceReady) {
    watchEscape();
    ui("busy", true);
    status(
      provider() === "bailian"
        ? "正在连接阿里云百炼全双工实时通道…"
        : provider() === "chatgpt" && !config.localVoice
          ? "Connecting to ChatGPT…"
          : liveModels[provider()]
            ? "Connecting to Gemini Live…"
            : provider() === "openrouter"
              ? "Preparing OpenRouter…"
              : provider() === "minicpm"
                ? "Loading MiniCPM Live…"
                : "Checking local Whisper…",
    );
    await client.voiceReady();
  }
  if (requested !== epoch) return;
  await release();
  if (requested !== epoch) return;
  voice = true;
  ui("busy", false);
  tray.setToolTip(listeningTip());
  watchEscape();
  status("Listening…");
  return { capture: !driver.hypr, rate: client.rate || 24000 };
});
// Prepare the local CLI during typing. No microphone, frames or prompt are sent.
ipcMain.on("warm", () => {
  if (!configured() || provider() !== "chatgpt" || live || busy || voice)
    return;
  try {
    const candidate = connect();
    const report = candidate.error;
    candidate.error = (message) => {
      if (busy || voice) report(message);
      else if (live === candidate) {
        live = null;
        if (
          /Sign in with ChatGPT|available ChatGPT vision model|Codex CLI/.test(
            message,
          )
        )
          ui("reconnect");
      }
    };
    idleTimer = setTimeout(() => {
      if (live === candidate) {
        candidate.close();
        live = null;
      }
    }, 90000);
  } catch (e) {
    if (/Codex CLI/.test(e.message)) ui("reconnect");
  }
});
ipcMain.on("command", async (_, input) => {
  if (!input.trim()) return;
  if (isStopCommand(input)) {
    stop();
    return;
  }
  tts.stop();
  const step = shortcuts.match(input, config.language);
  let directEl = null;
  let route = null;
  if (!step && process.platform === "win32") {
    const fg = winWindow.foregroundWindow();
    const snap = uia.getCachedSnapshot?.(fg?.hwnd);
    directEl = uia.matchElementCommand?.(input, snap) || null;
    if (!directEl)
      route = autonomy.routeUtterance(input, autonomyContext(fg, snap));
  }
  if (
    !step &&
    !directEl &&
    (!route || route.kind === "none") &&
    !configured()
  ) {
    ui("setup", input);
    return;
  }
  if (live) live.interrupt();
  else cancel();
  watchEscape();
  clearTimeout(idleTimer);
  const token = epoch;
  busy = true;
  ui("busy", true);
  try {
    await release();
    if (token !== epoch) return;

    if (step) {
      if (!["label", "open", "record", "copy_region"].includes(step.action))
        await delay(35);
      if (token !== epoch) return;
      const result = await act([step], true);
      if (token === epoch) {
        shortcuts.completed(step);
        finish(result || "Done");
      }
    } else if (directEl) {
      const result = await act([directEl], true);
      if (token === epoch) {
        finish(
          typeof result === "string" && result.startsWith("FAILED:")
            ? result
            : `已点击：${directEl.name}`,
        );
      }
    } else if (route && route.kind !== "none") {
      status(autonomy.explainRoute(route));
      const result = await act(routeSteps(route), true);
      if (token === epoch) finish(routeDoneMessage(route, result));
    } else {
      const client = connect();
      await client.ask(input).catch((e) => client.fail(e.message));
    }
  } catch (e) {
    if (token === epoch) stop(e.message);
  }
});
// Zero-token autonomy router context: map the cached UIA snapshot into the
// shape autonomy-router.js expects so short, unambiguous utterances never
// reach the model.
function autonomyContext(fg, snap) {
  const elements = Array.isArray(snap?.elements) ? snap.elements : [];
  const interactive = new Set(
    (uia.interactiveElements?.(snap) || []).map((el) => el.id),
  );
  return {
    platform: "win32",
    foreground: fg,
    cachedElements: elements
      .filter((el) => el && Number.isInteger(el.id))
      .map((el) => ({
        index: el.id,
        name: el.name || "",
        role: el.role || "",
        clickable: interactive.has(el.id),
        editable: el.role === "edit",
        enabled: el.enabled !== false,
      })),
    language: config.language,
  };
}
function routeSteps(route) {
  if (route.kind === "l0_click" || route.kind === "l0_type")
    return [route.step];
  if (route.kind === "web_search" || route.kind === "navigate")
    return [{ action: "navigate", text: route.url }];
  return [{ action: "open", text: route.text }];
}
function routeDoneMessage(route, result) {
  if (typeof result === "string" && result.startsWith("FAILED:")) return result;
  switch (route.kind) {
    case "l0_click":
      return `已点击：${route.step.text}`;
    case "l0_type":
      return "已输入文本";
    case "web_search":
      return "已打开搜索结果";
    case "open_app":
      return `已打开：${route.text}`;
    default:
      return "已打开网页";
  }
}
function windowFor(file, options) {
  const win = new BrowserWindow({
    frame: false,
    transparent: true,
    resizable: false,
    hasShadow: false,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
    },
    ...options,
  });
  win.setAlwaysOnTop(true, "floating");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, file + ".html"));
  return win;
}
if (!app.requestSingleInstanceLock() || process.argv.includes("--stop"))
  app.quit();
else
  app.whenReady().then(() => {
    configPath = path.join(app.getPath("userData"), "preferences.json");
    if (fs.existsSync(configPath)) {
      try {
        const saved = JSON.parse(fs.readFileSync(configPath, "utf8"));
        if (saved && typeof saved === "object") config = saved;
      } catch {
        console.warn("Could not read preferences. Using defaults.");
      }
    }
    config = applyBailianDefaults(config);
    session.defaultSession.setDisplayMediaRequestHandler(
      async (req, callback) => {
        if (req.frame !== bar.webContents.mainFrame) return callback({});
        try {
          const sources = await desktopCapturer.getSources({
            types: ["screen"],
            thumbnailSize: { width: 0, height: 0 },
          });
          const video =
            sources.find((s) => s.display_id === String(primary().id)) ||
            (sources.length === 1 ? sources[0] : null);
          callback(video ? { video } : {});
        } catch {
          callback({});
        }
      },
    );
    overlay = windowFor("overlay", { focusable: false, ...primary().bounds });
    overlay.setIgnoreMouseEvents(true);
    bar = windowFor("bar", {
      width: 480,
      height: 94,
      ...(mac ? { type: "panel" } : {}),
    });
    visibility = new Visibility(bar);
    position(94);
    let activeTimer = null;
    if (process.platform === "win32") {
      let lastForegroundHwnd = null;
      activeTimer = setInterval(() => {
        if (!bar || bar.isDestroyed()) return;
        if (bar.isFocused()) return;
        previous = driver.active();
        const fg = winWindow.foregroundWindow();
        if (fg?.hwnd && fg.hwnd !== lastForegroundHwnd) {
          lastForegroundHwnd = fg.hwnd;
          scheduleUiaWarmup(fg);
        }
      }, 200);
      activeTimer.unref();
    }
    const toggle = () => {
      if (!bar || bar.isDestroyed()) return;
      if (bar.isFocused()) {
        stop();
        bar.hide();
      } else show();
    };
    shortcut = globalShortcut.register("Control+Space", toggle)
      ? "Ctrl + Space"
      : globalShortcut.register("Alt+Space", toggle)
        ? "Alt + Space"
        : "Tray only";
    tray = new Tray(
      nativeImage
        .createFromPath(path.join(__dirname, "../assets/tray.png"))
        .resize({ width: 18, height: 18 }),
    );
    tray.setToolTip("ProSkydive");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "显示 ProSkydive", click: show },
        { label: "停止", click: () => stop() },
        { label: "检查更新…", click: () => updates.check() },
        { type: "separator" },
        { label: "退出 ProSkydive", click: () => app.quit() },
      ]),
    );
    tray.on("click", show);
    updates.schedule(config.automaticUpdates);
    app.on("activate", show);
    app.on("second-instance", (_, argv) => {
      if (argv.includes("--stop")) {
        stop();
        bar.hide();
      } else show();
    });
    screen.on("display-metrics-changed", () => {
      if (bar && !bar.isDestroyed()) position(bar.getBounds().height);
    });
    bar.once("ready-to-show", show);
    bar.on("closed", () => {
      clearInterval(activeTimer);
      activeTimer = null;
      clearTimeout(uiaWarmupTimer);
      uiaWarmupTimer = null;
      pendingUiaWarmup = null;
      disarm();
      clearTimeout(clearMarks);
      tts.close();
      closeLabelWorker();
      live?.close();
      auth?.close();
      app.quit();
    });
    if (process.platform === "win32") {
      try {
        Promise.resolve(uia.preload?.()).catch(() => {});
      } catch {}
    }
  });
app.on("before-quit", () => {
  clearTimeout(clearMarks);
  browserCdp.close();
  uia.close();
});
app.on("will-quit", () => {
  tts.close();
  closeLabelWorker();
  live?.close();
  auth?.close();
  globalShortcut.unregisterAll();
});
