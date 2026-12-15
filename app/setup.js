const names = {
  bailian: "阿里云百炼全双工",
  chatgpt: "ChatGPT",
  api: "OpenAI",
  gemini: "Google Gemini",
  routerlive: "OpenRouter",
  openrouter: "OpenRouter",
  vercel: "Vercel AI Gateway",
  custom: "OpenAI 兼容 API",
  ollama: "Ollama",
  studio: "MonstarX Studio",
  minicpm: "本地实时",
};
const descriptions = {
  bailian:
    "当前模式为阿里云百炼全国产双脑全双工：Qwen-Omni-Realtime 负责全双工语音对话与意图理解，GUI-Plus / Qwen3-VL 专用执行脑负责自主看屏多步控电脑。自动读取 ~/.bailian/config.json 密钥，支持原生实时语音回复，可与 Google Gemini 4 Live 在设置中一键切换对比。",
  chatgpt:
    "使用你的 Codex 登录身份和 ChatGPT 套餐额度。选中的屏幕画面和语音片段会发送给 ChatGPT。",
  api: "OpenAI 会对 Realtime 单独计费，与 ChatGPT 分开。监听期间，音频会连同选中的屏幕画面一起流式传输给 OpenAI。",
  gemini:
    "监听期间，Google 会接收麦克风音频和你主屏幕的画面（最高每秒 1 帧），即使处于静音（silence）状态也不例外。免费套餐的数据可能用于改进 Google 产品。",
  routerlive:
    "监听期间，OpenRouter 和 Google 会接收麦克风音频和你主屏幕的画面（最高每秒 1 帧），即使在静音（silence）状态也不例外。使用你的 OpenRouter 密钥和额度。实时模式目前处于 Alpha 阶段。",
  vercel:
    "Gemini 4 Neon Fast 使用 Vercel 价格更高的 Fast 档位。Vercel 和模型提供商会按需接收提示词和屏幕截图。语音使用本地 Whisper。",
  custom:
    "请选择支持图像和工具调用的模型。你的服务器会按需接收提示词和屏幕截图。Whisper 会将麦克风音频保留在这台电脑上。",
  openrouter:
    "OpenRouter 会向你的 API 账户计费。你的提示词、屏幕画面和语音片段可能会发送给第三方模型提供商。",
  ollama:
    "请选择本地视觉模型，并关闭 Ollama 云端功能。语音指令由这台电脑上的 Whisper 处理。",
  studio:
    "在 MonstarX Studio 中加载视觉模型，然后刷新。语音指令由本地 Whisper 处理，无需 API 密钥。",
  minicpm:
    "监听期间，MiniCPM 会接收你的麦克风音频和每秒一帧的屏幕画面，即使静音时也是如此。它会在这台电脑上写入临时文件。回复仅支持只读操作，输入内置命令才能执行操作。",
};
const localProviders = ["studio", "minicpm", "ollama"];
let localSpeech = false;
let prefs,
  page,
  generation = 0,
  choices = [],
  remove = false,
  first = false,
  checking = false;
const tested = new Set();
const selected = () => $("provider").value;
const modelId = () =>
  $("model").hidden ? $("modelList").value : $("model").value.trim();
const chatWhisper = () => selected() === "chatgpt" && $("localVoice").checked;
const usesWhisper = () =>
  chatWhisper() ||
  ["studio", "ollama", "vercel", "custom"].includes(selected());
const languageEntry = () =>
  prefs.languages.find(({ id }) => id === $("language").value);
const speechBlocked = () => usesWhisper() && languageEntry()?.whisper === false;
const canSpeak = () =>
  !speechBlocked() &&
  (chatWhisper()
    ? localSpeech && choices.some((m) => m.id === modelId())
    : choices.some((m) => m.id === modelId() && m.audio) ||
      selected() === "api" ||
      (["ollama", "vercel", "custom"].includes(selected()) && localSpeech));

function loadLanguages() {
  $("language").replaceChildren(
    new Option("自动 · 跟随我的请求", "auto"),
    ...prefs.languages.map(({ id, label, native }) => {
      const text = !native || label === native ? label : label + " · " + native;
      return new Option(text, id);
    }),
  );
  $("language").value = prefs.language;
}

function updateLanguage() {
  const entry = languageEntry();
  $("languageHint").hidden = !entry && !usesWhisper();
  $("languageHint").textContent =
    selected() === "minicpm"
      ? "MiniCPM 会自行处理语音语言。此设置仅应用于内置文本命令。"
      : speechBlocked()
        ? "仅文本（Text only）。Whisper 无法转写 " +
          entry.label +
          "。如需语音，请选择支持该语言的连接方式。"
        : usesWhisper()
          ? "语音使用多语言 Whisper 识别。较旧的 base.en 安装仅支持英语。"
          : "应用于命令和回复。语音支持取决于所选模型。";
  const examples = $("languageExamples");
  examples.hidden = !entry?.examples;
  examples.replaceChildren();
  if (entry?.examples) {
    examples.append("试试 ");
    for (const text of entry.examples.slice(0, 2)) {
      const example = document.createElement("bdi");
      example.lang = entry.id;
      example.textContent = "“" + text + "”";
      if (examples.childElementCount) examples.append(" 或 ");
      examples.append(example);
    }
  }
}
const message = (e) =>
  e.message.replace(/^Error invoking remote method '[^']+': Error: /, "");
function warning(text = "") {
  $("setupError").hidden = !text;
  $("setupError").textContent = text;
  if (text) $("setupError").scrollIntoView({ block: "nearest" });
}
function displayModel(provider, id) {
  $("activeModel").textContent = names[provider] + " · " + (id || "自动模型");
  $("identity").hidden = !$("settings").hidden;
}
function buttons() {
  const next = first && page !== "Permissions";
  $("save").textContent = next
    ? "继续"
    : first && canSpeak()
      ? "开始监听"
      : "保存更改";
  $("secondary").textContent = next
    ? "暂不设置"
    : first && canSpeak()
      ? "仅用文本"
      : "取消";
  $("save").disabled =
    checking ||
    (!choices.length &&
      ["chatgpt", "openrouter", "vercel", "studio", "minicpm"].includes(
        selected(),
      ));
  $("secondary").disabled = checking;
}
const settingTabs = ["Connection", "Permissions", "Options", "Speech"];
function tabs(name) {
  page = name;
  for (const tab of settingTabs) {
    $(
      tab === "Connection"
        ? "connectionPage"
        : tab === "Permissions"
          ? "permissionPage"
          : tab === "Options"
            ? "optionsPage"
            : "speechPage",
    ).hidden = name !== tab;
    $("tab" + tab).setAttribute("aria-pressed", String(name === tab));
  }
  $("settings").scrollTop = 0;
  warning();
  buttons();
  if (page === "Permissions") refreshPermissions();
}
for (const tab of settingTabs) $("tab" + tab).onclick = () => tabs(tab);
function capabilities() {
  const tiers =
    selected() === "chatgpt" && choices.find((m) => m.id === modelId())?.tiers;
  $("speedOptions").hidden = !tiers?.length;
  $("speed").replaceChildren(
    new Option("使用 Codex 设置", ""),
    ...(tiers || []).map((t) => new Option(t.name, t.id)),
  );
  if (tiers && tiers.some((t) => t.id === prefs.speed))
    $("speed").value = prefs.speed;
  refreshVoice();
}
let customRoot = "";
function updateCustomRoot() {
  const cred = prefs.credentials.custom;
  let root = "";
  let hint =
    "请使用 HTTPS 或本地服务器。ProSkydive 会自动补全 /chat/completions。";
  try {
    root = normalizeBaseUrl($("baseUrl").value);
  } catch (error) {
    if ($("baseUrl").value.trim()) hint = error.message;
  }
  // Never carry a freshly typed key across a change of destination either.
  if (customRoot !== root) $("key").value = "";
  customRoot = root;
  const changed = !!prefs.customBaseUrl && root !== prefs.customBaseUrl;
  const fromEnv = !!root && root === cred.envBaseUrl;
  const saved = cred.saved && !changed && !remove;
  if (changed && root) hint = "保存新的 URL 会清除之前的密钥并关闭自动监听。";
  $("baseHint").textContent = hint;
  $("key").disabled = !root || fromEnv;
  $("key").placeholder = fromEnv
    ? "正在使用 OPENSKY_CUSTOM_API_KEY"
    : saved
      ? "已保存在你的密钥库中"
      : remove
        ? "保存后将移除密钥"
        : "无需密钥时可留空";
  $("remove").hidden = !saved || fromEnv;
  $("autoListen").disabled = changed;
  if (changed) $("autoListen").checked = false;
}
$("baseUrl").oninput = () => {
  warning();
  updateCustomRoot();
  refreshVoice();
};
function refreshVoice() {
  updateLanguage();
  const live = prefs.liveModels[selected()] || selected() === "minicpm";
  $("capability").textContent = live
    ? "Live audio + video"
    : canSpeak()
      ? "语音 + 屏幕"
      : "文本 + 屏幕";
  $("voiceOptions").hidden = !canSpeak();
  $("micDetail").textContent = canSpeak()
    ? "允许语音指令。打字输入时可不必开启。"
    : "现在可以检查访问权限。请选择语音模型或启用本地语音后再监听。";
  $("voiceNote").textContent = $("autoListen").disabled
    ? "请先保存新的 API 地址，然后即可在此开启自动监听。"
    : selected() === "minicpm"
      ? "ProSkydive 打开时会开始将麦克风音频和屏幕画面流式传输到本地 MiniCPM 服务器。"
      : usesWhisper()
        ? "启动时开启麦克风。Whisper 在本地转写语音。所选视觉模型会按需接收文本和屏幕截图。"
        : live
          ? "打开 ProSkydive 后，会将麦克风和主屏幕流式传输到 " +
            (selected() === "gemini" ? "Google" : "OpenRouter 和 Google") +
            "，直到你停止。可能产生 API 费用。"
          : selected() === "api"
            ? "打开 ProSkydive 时开始将麦克风音频流式传输到 OpenAI。"
            : "打开 ProSkydive 时开启麦克风。语音指令和屏幕画面会发送给 " +
              names[selected()] +
              "。";
  buttons();
}
function populate(list, custom = false) {
  choices = list;
  const menu = $("modelList");
  const saved = prefs.models[selected()];
  const manual = selected() === "custom";
  $("modelLabel").htmlFor = manual ? "model" : "modelList";
  menu.replaceChildren(
    ...list.map(
      (m) =>
        new Option(
          m.id +
            (m.audio && (!usesWhisper() || chatWhisper()) ? " · 语音" : ""),
          m.id,
        ),
    ),
  );
  if (custom) menu.add(new Option("自定义模型…", "custom"));
  menu.hidden = manual;
  if (list.some((m) => m.id === saved)) menu.value = saved;
  else if (custom && saved && (selected() !== "ollama" || !list.length))
    menu.value = "custom";
  $("model").value = saved || "";
  $("model").hidden = !manual && menu.value !== "custom";
  capabilities();
}
$("modelList").onchange = () => {
  $("model").hidden = $("modelList").value !== "custom";
  if (!$("model").hidden) $("model").focus();
  capabilities();
};
$("model").oninput = capabilities;
$("language").onchange = refreshVoice;
let speechCheck = 0;
async function checkChatSpeech() {
  const ticket = ++speechCheck;
  const providerTicket = generation;
  localSpeech = false;
  $("localPanel").hidden = !chatWhisper();
  $("notice").textContent = chatWhisper()
    ? "音频保留在这台电脑上。即使 Whisper 停止，你仍可打字输入。模型请求受 ChatGPT 套餐额度限制。"
    : descriptions.chatgpt;
  refreshVoice();
  if (!chatWhisper()) return;
  $("localState").textContent = "正在检查本地 Whisper…";
  const result = await sky
    .invoke("gatewayModels", "chatgpt")
    .catch(() => ({ speech: false }));
  if (ticket !== speechCheck || providerTicket !== generation) return;
  localSpeech = result.speech;
  $("localState").textContent = localSpeech
    ? "Whisper ready"
    : "仅文本 · 启动 Whisper 以使用语音";
  refreshVoice();
}
$("localVoice").onchange = () => {
  $("autoListen").checked = false;
  return checkChatSpeech();
};
async function loadProvider(login = false, detect = false, refresh = false) {
  const ticket = ++generation;
  const id = selected();
  const cred = prefs.credentials[id];
  // Switching providers must never opt someone into sharing their screen on launch.
  if (!refresh)
    $("autoListen").checked =
      prefs.provider === id &&
      prefs.autoListen &&
      (id !== "chatgpt" || chatWhisper() === !!prefs.localVoice);
  $("getKey").hidden = !cred || !!cred.env || id === "custom";
  if (!refresh) {
    remove = false;
    $("key").value = "";
    $("autoListen").disabled = false;
    if (id === "custom") {
      $("baseUrl").value = prefs.customBaseUrl || cred.envBaseUrl;
      updateCustomRoot();
    }
  }
  warning();
  $("customBase").hidden = id !== "custom";
  $("api").hidden = !cred;
  $("plan").hidden = id !== "chatgpt";
  $("chatVoice").hidden = id !== "chatgpt";
  $("localPanel").hidden = !localProviders.includes(id) && !usesWhisper();
  localSpeech = false;
  $("notice").textContent = descriptions[id];
  $("fallback").hidden = true;
  $("login").hidden = true;
  $("account").textContent = login
    ? "请在浏览器中完成登录…"
    : "正在检查 ChatGPT…";
  if (cred)
    $("keyLabel").textContent =
      id === "custom" ? "API 密钥（可选）" : names[id] + " API key";
  if (cred && id !== "custom" && !refresh) {
    $("key").disabled = !!cred.env;
    $("key").placeholder = cred.env
      ? "正在使用 " + cred.env
      : cred.saved
        ? "已保存在你的密钥库中"
        : id === "vercel"
          ? "粘贴你的 AI Gateway 密钥"
          : id === "gemini"
            ? "粘贴你的 Google AI Studio 密钥"
            : id === "openrouter" || id === "routerlive"
              ? "sk-or-…"
              : "sk-…";
    $("remove").hidden = !cred.saved || !!cred.env;
  }
  if (prefs.liveModels[id]) {
    populate(prefs.liveModels[id].map((id) => ({ id, audio: true })));
    return;
  }
  if (id === "api") {
    populate(
      [
        { id: "gpt-realtime-2.1", audio: true },
        { id: "gpt-realtime-2.1-mini", audio: true },
        { id: "gpt-realtime", audio: true },
      ],
      true,
    );
    return;
  }
  if (id === "vercel" || id === "custom") {
    $("localState").textContent = "正在检查本地 Whisper…";
    if (id === "vercel" || !refresh) populate([]);
    if (id === "vercel")
      $("modelList").replaceChildren(new Option("正在加载视觉模型…", ""));
    const result = await sky.invoke("gatewayModels", id);
    if (ticket !== generation) return;
    localSpeech = result.speech;
    $("localState").textContent = localSpeech
      ? "Whisper ready"
      : "仅文本 · 启动 Whisper 以使用语音";
    if (id === "custom") {
      refreshVoice();
      return;
    }
    if (!result.models.length) {
      warning("无法加载网关模型目录。请检查模型 ID 或刷新重试。");
    }
    populate(
      result.models.length ? result.models : [{ id: prefs.models.vercel }],
      true,
    );
    return;
  }
  if (localProviders.includes(id)) {
    $("localState").textContent = "正在检查本地服务…";
    populate([]);
    $("modelList").replaceChildren(new Option("正在查找模型…", ""));
    const result = await sky.invoke("localModels", id);
    if (ticket !== generation) return;
    localSpeech = result.speech;
    const mini = id === "minicpm";
    const models =
      mini && !result.error ? [prefs.models.minicpm] : result.models;
    $("localState").textContent =
      result.error ||
      (mini
        ? "实时服务已就绪 · 位于本机"
        : result.speech
          ? "Whisper ready"
          : "仅文本 · 启动 Whisper 以使用语音");
    populate(
      models.map((id) => ({ id, audio: mini || localSpeech })),
      id === "ollama",
    );
    if (!models.length && id !== "ollama")
      $("modelList").replaceChildren(new Option("未连接任何模型", ""));
    return;
  }
  populate([]);
  $("modelList").add(new Option("正在检查可用模型…", ""));
  if (id === "chatgpt") checkChatSpeech();
  let list = [],
    reason = "";
  try {
    list =
      id === "chatgpt"
        ? await sky.invoke("account", login)
        : await sky.invoke("routerModels");
  } catch (e) {
    reason = message(e);
  }
  if (ticket !== generation) return;
  if (id === "chatgpt") {
    if (!list.length && detect) {
      $("provider").value = prefs.fallbackProvider;
      const loading = loadProvider();
      $("fallback").hidden = false;
      $("fallback").textContent =
        "未检测到可用的 ChatGPT 会话。请在上方输入密钥，或选择 ChatGPT 进行登录。";
      await loading;
      return;
    }
    $("account").textContent = list.length
      ? "已连接到 ChatGPT"
      : reason || "请登录以加载模型。";
    $("login").hidden = !!list.length;
    if (!list.length) {
      $("modelList").replaceChildren(new Option("无可用模型", ""));
      return;
    }
  }
  if (id === "openrouter" && !list.length) {
    list = [{ id: prefs.defaults.openrouter, audio: true }];
    warning("无法加载 OpenRouter 目录，已显示默认模型。");
  }
  populate(list);
}
$("rescan").onclick = () =>
  chatWhisper() ? checkChatSpeech() : loadProvider(false, false, true);
$("localGuide").onclick = () =>
  sky.invoke("localGuide").catch((e) => warning(message(e)));
$("login").onclick = () => loadProvider(true);
$("getKey").onclick = () =>
  sky.invoke("getKey", selected()).catch((e) => warning(message(e)));
$("provider").onchange = () => loadProvider();
$("remove").onclick = () => {
  remove = true;
  $("key").value = "";
  $("key").placeholder = "保存后将移除密钥";
  $("remove").hidden = true;
};
function isReady(name, state) {
  // Never let an old successful media test mask a macOS grant that was revoked.
  return state === "ready" || (state === "test" && tested.has(name));
}
async function refreshPermissions() {
  const p = await sky.invoke("permissions");
  prefs.permissions = p;
  $("inputName").textContent =
    prefs.platform === "darwin" ? "辅助功能" : "桌面控制";
  $("inputDetail").textContent = p.detail;
  $("screenDetail").textContent = p.screenDetail || "读取你的屏幕以定位控件。";
  for (const name of ["input", "screen", "mic"]) {
    const ready = isReady(name, p[name]);
    const button = $(name + "Perm");
    button.disabled = ready || checking || p[name] === "restricted";
    button.textContent = ready
      ? "✓ 已就绪（Ready）"
      : p[name] === "settings"
        ? "设置（Settings）↗"
        : p[name] === "restricted"
          ? "受限"
          : p[name] === "help"
            ? "设置向导 ↗"
            : p[name] === "allow"
              ? "允许（Allow）↗"
              : "测试";
  }
}
async function checkPermission(name) {
  if (prefs.permissions[name] === "help") {
    await sky.invoke("permissions", "help");
    return;
  }
  if (name === "mic" && prefs.platform === "darwin") {
    await sky.invoke("permissions", "mic");
    return;
  }
  if (name === "input") {
    await sky.invoke("permissions", "input");
    return;
  }
  try {
    if (name === "screen" && (await sky.invoke("testScreen"))) {
      tested.add(name);
      return;
    }
    const sample =
      name === "mic"
        ? await navigator.mediaDevices.getUserMedia({ audio: true })
        : await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: false,
          });
    sample.getTracks().forEach((t) => t.stop());
    tested.add(name);
  } catch (e) {
    if (
      prefs.platform === "darwin" ||
      (name === "mic" && prefs.platform === "win32")
    )
      await sky.invoke("permissions", name);
    throw Error(
      (name === "mic" ? "麦克风" : "屏幕") +
        "访问失败。" +
        message(e) +
        (prefs.platform === "darwin"
          ? " 授权后请退出并重新打开 ProSkydive。"
          : ""),
    );
  }
}
async function checkAccess(names) {
  if (checking) return;
  checking = true;
  buttons();
  warning();
  $("checkAll").disabled = true;
  for (const tab of settingTabs) $("tab" + tab).disabled = true;
  const errors = [];
  try {
    await refreshPermissions();
    for (const name of names) {
      if ($("settings").hidden) break;
      if (isReady(name, prefs.permissions[name])) continue;
      if (prefs.permissions[name] === "help" && names.length > 1) {
        errors.push(
          name === "input"
            ? prefs.permissions.detail
            : prefs.permissions.screenDetail,
        );
        continue;
      }
      try {
        await checkPermission(name);
      } catch (e) {
        errors.push(message(e));
      }
    }
  } finally {
    checking = false;
    $("checkAll").disabled = false;
    for (const tab of settingTabs) $("tab" + tab).disabled = false;
    buttons();
    await refreshPermissions();
    if (errors.length) warning(errors.join(" "));
  }
}
for (const name of ["input", "screen", "mic"])
  $(name + "Perm").onclick = () => checkAccess([name]);
$("checkAll").onclick = () => checkAccess(["input", "screen", "mic"]);
window.addEventListener("focus", () => {
  if (page === "Permissions" && !$("settings").hidden && !checking) {
    tested.clear();
    refreshPermissions();
  }
});
function closeSettings() {
  generation++;
  $("settings").hidden = true;
  $("command").hidden = false;
  $("identity").hidden = !prefs?.onboarded;
  $("key").value = "";
  if ($("ttsKey")) $("ttsKey").value = "";
  if ($("ttsTestStatus")) $("ttsTestStatus").textContent = "";
  input.focus();
}
async function openSettings(saved, reconnect = false) {
  sky.send("stop");
  prefs = saved || (await sky.invoke("settings"));
  tested.clear();
  first = !prefs.onboarded;
  $("title").textContent = first ? "欢迎使用 ProSkydive" : "ProSkydive 设置";
  $("subtitle").textContent = first
    ? "选择连接方式，然后检查访问权限。"
    : "管理你的连接和桌面访问权限。";
  $("command").hidden = $("identity").hidden = true;
  $("settings").hidden = false;
  $("shortcut").textContent = prefs.shortcut;
  $("pointerMode").value = prefs.pointerMode;
  $("appVersion").textContent = "ProSkydive " + prefs.version;
  $("updateRow").hidden = !prefs.packaged;
  $("automaticUpdates").checked = prefs.automaticUpdates;
  $("provider").value = prefs.provider;
  $("localVoice").checked = !!prefs.localVoice;
  loadLanguages();
  $("preferences").value = prefs.preferences;
  $("slow").checked = prefs.slow;
  $("autoListen").checked = prefs.autoListen;
  const sp = prefs.speech || {};
  $("ttsEnabled").checked = !!sp.enabled;
  $("ttsModel").value = sp.model || "cosyvoice-v3-flash";
  $("ttsVoice").value = sp.voice || "longanyang";
  $("ttsRegion").value = sp.region || "cn-beijing";
  $("ttsWorkspace").value = sp.workspaceId || "";
  $("ttsStream").checked = sp.stream !== false;
  $("ttsKey").value = "";
  const ttsCred = sp.credentials || {};
  $("ttsKey").disabled = !!ttsCred.env;
  $("ttsKeyHint").textContent = ttsCred.env
    ? "正在使用环境变量 " + ttsCred.env + "。"
    : ttsCred.saved
      ? "百炼 API 密钥已安全保存。"
      : ttsCred.cli
        ? "已自动读取 ~/.bailian/config.json 中的百炼密钥。"
        : "请输入百炼 API 密钥，或使用百炼 CLI 登录。";
  $("ttsTestStatus").textContent = "";
  tabs("Connection");
  sky.send("resize", document.querySelector("main").offsetHeight + 32);
  await loadProvider(false, first || reconnect);
}
$("back").onclick = closeSettings;
$("gear").onclick = () => openSettings();
$("testSpeech").onclick = async () => {
  $("ttsTestStatus").textContent = "试听中…";
  $("testSpeech").disabled = true;
  try {
    await sky.invoke("testSpeech", {
      enabled: true,
      model: $("ttsModel").value,
      voice: $("ttsVoice").value.trim() || "longanyang",
      region: $("ttsRegion").value,
      workspaceId: $("ttsWorkspace").value.trim(),
      apiKey: $("ttsKey").disabled ? "" : $("ttsKey").value.trim(),
    });
    $("ttsTestStatus").textContent = "正在播放示例…";
  } catch (e) {
    $("ttsTestStatus").textContent = message(e);
  } finally {
    $("testSpeech").disabled = false;
  }
};
async function save(listen) {
  if (checking || $("save").disabled) return;
  const id = selected();
  const cred = prefs.credentials[id];
  if (
    id !== "custom" &&
    cred &&
    !cred.env &&
    !cred.saved &&
    !cred.cli &&
    !$("key").value.trim()
  ) {
    tabs("Connection");
    warning("请输入 " + names[id] + " API key，或选择其他连接方式。");
    $("key").focus();
    return;
  }
  if (id === "custom") {
    updateCustomRoot();
    if (!customRoot) {
      tabs("Connection");
      $("baseUrl").focus();
      warning(
        $("baseUrl").value.trim()
          ? $("baseHint").textContent
          : "请输入 API 基础地址。",
      );
      return;
    }
  }
  if (!modelId()) {
    tabs("Connection");
    warning("请先选择模型。");
    return;
  }
  if (first && page !== "Permissions") {
    tabs("Permissions");
    return;
  }
  const start = listen && canSpeak() && (!remove || !!$("key").value.trim());
  if (start) {
    await checkAccess(["input", "screen", "mic"]);
    if ($("settings").hidden || !$("setupError").hidden) return;
  }
  try {
    $("save").disabled = true;
    prefs = await sky.invoke("save", {
      provider: id,
      model: modelId(),
      baseUrl: id === "custom" ? customRoot : undefined,
      language: $("language").value,
      speed: $("speed").value,
      localVoice: chatWhisper(),
      key: cred ? $("key").value.trim() : "",
      remove,
      preferences: $("preferences").value,
      slow: $("slow").checked,
      autoListen: canSpeak() && $("autoListen").checked && (!first || start),
      speech: {
        enabled: $("ttsEnabled").checked,
        model: $("ttsModel").value,
        voice: $("ttsVoice").value.trim() || "longanyang",
        region: $("ttsRegion").value,
        workspaceId: $("ttsWorkspace").value.trim(),
        stream: $("ttsStream").checked,
        apiKey: $("ttsKey").disabled ? "" : $("ttsKey").value.trim(),
      },
    });
    applyLanguage(prefs);
    closeSettings();
    displayModel(id, prefs.models[id]);
    if (start) await beginVoice();
    else if (id === "chatgpt") sky.send("warm");
  } catch (e) {
    tabs("Connection");
    warning(message(e));
  } finally {
    buttons();
  }
}
$("settings").onsubmit = (e) => {
  e.preventDefault();
  save(first);
};
$("secondary").onclick = () =>
  first && page === "Permissions" && canSpeak() ? save(false) : closeSettings();
sky
  .invoke("settings")
  .then(async (saved) => {
    prefs = saved;
    applyLanguage(saved);
    if (!saved.onboarded) {
      await openSettings(saved);
      return;
    }
    displayModel(saved.provider, saved.models[saved.provider]);
    if (saved.autoListen) await beginVoice(true);
    else if (saved.provider === "chatgpt") sky.send("warm");
  })
  .catch(fail);

$("checkUpdates").onclick = async () => {
  try {
    await sky.invoke("checkUpdates");
  } catch (e) {
    warning(message(e));
  }
};
$("pointerMode").onchange = async () => {
  const select = $("pointerMode");
  select.disabled = true;
  try {
    await sky.invoke("pointerMode", select.value);
    prefs.pointerMode = select.value;
  } catch (e) {
    select.value = prefs.pointerMode;
    warning(message(e));
  } finally {
    select.disabled = false;
  }
};
$("automaticUpdates").onchange = async () => {
  const toggle = $("automaticUpdates");
  toggle.disabled = true;
  try {
    await sky.invoke("automaticUpdates", toggle.checked);
    prefs.automaticUpdates = toggle.checked;
  } catch (e) {
    toggle.checked = prefs.automaticUpdates;
    warning(message(e));
  } finally {
    toggle.disabled = false;
  }
};
