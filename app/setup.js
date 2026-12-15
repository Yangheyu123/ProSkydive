const names = {
  chatgpt: "ChatGPT",
  api: "OpenAI",
  gemini: "Google Gemini",
  routerlive: "OpenRouter",
  openrouter: "OpenRouter",
  vercel: "Vercel AI Gateway",
  custom: "OpenAI-compatible API",
  ollama: "Ollama",
  studio: "MonstarX Studio",
  minicpm: "Local live",
};
const descriptions = {
  chatgpt:
    "Uses your Codex sign-in and ChatGPT plan limits. Selected screen images and voice clips go to ChatGPT.",
  api: "OpenAI bills Realtime separately from ChatGPT. While listening, audio streams to OpenAI along with selected screen images.",
  gemini:
    "While listening, Google receives mic audio and your primary screen at up to 1 frame/sec, even during silence. Free-tier data may be used to improve Google products.",
  routerlive:
    "While listening, OpenRouter and Google receive mic audio and your primary screen at up to 1 frame/sec, even during silence. Uses your OpenRouter key and credits. Realtime is in alpha.",
  vercel:
    "Gemini 4 Neon Fast uses Vercel’s higher-priced Fast tier. Vercel and the model provider receive prompts and screenshots on demand. Voice uses local Whisper.",
  custom:
    "Choose a model that accepts images and tool calls. Your server receives prompts and screenshots on demand. Whisper keeps microphone audio on this computer.",
  openrouter:
    "OpenRouter bills your API account. Your prompts, screen images and voice clips may go to third-party model providers.",
  ollama:
    "Choose a local vision model. Turn off Ollama cloud features. Whisper runs on this computer for voice commands.",
  studio:
    "Load a vision model in MonstarX Studio, then refresh. Whisper handles spoken commands locally. No API key needed.",
  minicpm:
    "While listening, MiniCPM receives your mic and a screen image every second, even in silence. It writes temporary files on this computer. Replies are read-only. Type built-in commands to act.",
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
    new Option("Automatic · Match my request", "auto"),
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
      ? "MiniCPM handles spoken language itself. This setting applies to built-in text commands."
      : speechBlocked()
        ? "Text only. Whisper can’t transcribe " +
          entry.label +
          ". To speak, choose a connection that supports it."
        : usesWhisper()
          ? "Use multilingual Whisper for speech. Older base.en installs only recognize English."
          : "Applies to commands and replies. Voice support depends on the model.";
  const examples = $("languageExamples");
  examples.hidden = !entry?.examples;
  examples.replaceChildren();
  if (entry?.examples) {
    examples.append("Try ");
    for (const text of entry.examples.slice(0, 2)) {
      const example = document.createElement("bdi");
      example.lang = entry.id;
      example.textContent = "“" + text + "”";
      if (examples.childElementCount) examples.append(" or ");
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
  $("activeModel").textContent =
    names[provider] + " · " + (id || "Automatic model");
  $("identity").hidden = !$("settings").hidden;
}
function buttons() {
  const next = first && page !== "Permissions";
  $("save").textContent = next
    ? "Continue"
    : first && canSpeak()
      ? "Start listening"
      : "Save changes";
  $("secondary").textContent = next
    ? "Skip for now"
    : first && canSpeak()
      ? "Use text only"
      : "Cancel";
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
    new Option("Use Codex settings", ""),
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
  let hint = "Use HTTPS or a local server. Opensky adds /chat/completions.";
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
  if (changed && root)
    hint =
      "Saving a new URL clears the previous key and turns off automatic listening.";
  $("baseHint").textContent = hint;
  $("key").disabled = !root || fromEnv;
  $("key").placeholder = fromEnv
    ? "Using OPENSKY_CUSTOM_API_KEY"
    : saved
      ? "Saved in your key store"
      : remove
        ? "Key will be removed on save"
        : "Leave blank if no key is required";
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
      ? "Voice + screen"
      : "Text + screen";
  $("voiceOptions").hidden = !canSpeak();
  $("micDetail").textContent = canSpeak()
    ? "Allow voice commands. Optional for typing."
    : "You can check access now. Choose a voice model or enable local speech to listen.";
  $("voiceNote").textContent = $("autoListen").disabled
    ? "Save the new API URL first. You can then turn on automatic listening here."
    : selected() === "minicpm"
      ? "Starts streaming mic audio and screen images to the local MiniCPM server when Opensky opens."
      : usesWhisper()
        ? "Starts the microphone on launch. Whisper transcribes speech locally. Your selected vision model gets text and screen images as needed."
        : live
          ? "Opening Opensky will stream your mic and primary screen to " +
            (selected() === "gemini" ? "Google" : "OpenRouter and Google") +
            " until you stop. API charges may apply."
          : selected() === "api"
            ? "Starts streaming microphone audio to OpenAI when Opensky opens."
            : "Starts the microphone when Opensky opens. Spoken commands and screen images go to " +
              names[selected()] +
              ".";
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
            (m.audio && (!usesWhisper() || chatWhisper()) ? " · Voice" : ""),
          m.id,
        ),
    ),
  );
  if (custom) menu.add(new Option("Custom model…", "custom"));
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
    ? "Audio stays on this computer. If Whisper stops, you can still type. ChatGPT plan limits apply to model requests."
    : descriptions.chatgpt;
  refreshVoice();
  if (!chatWhisper()) return;
  $("localState").textContent = "Checking local Whisper…";
  const result = await sky
    .invoke("gatewayModels", "chatgpt")
    .catch(() => ({ speech: false }));
  if (ticket !== speechCheck || providerTicket !== generation) return;
  localSpeech = result.speech;
  $("localState").textContent = localSpeech
    ? "Whisper ready"
    : "Text only · Start Whisper to use voice";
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
    ? "Finish signing in in your browser…"
    : "Checking ChatGPT…";
  if (cred)
    $("keyLabel").textContent =
      id === "custom" ? "API key (optional)" : names[id] + " API key";
  if (cred && id !== "custom" && !refresh) {
    $("key").disabled = !!cred.env;
    $("key").placeholder = cred.env
      ? "Using " + cred.env
      : cred.saved
        ? "Saved in your key store"
        : id === "vercel"
          ? "Paste your AI Gateway key"
          : id === "gemini"
            ? "Paste your Google AI Studio key"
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
    $("localState").textContent = "Checking local Whisper…";
    if (id === "vercel" || !refresh) populate([]);
    if (id === "vercel")
      $("modelList").replaceChildren(new Option("Loading vision models…", ""));
    const result = await sky.invoke("gatewayModels", id);
    if (ticket !== generation) return;
    localSpeech = result.speech;
    $("localState").textContent = localSpeech
      ? "Whisper ready"
      : "Text only · Start Whisper to use voice";
    if (id === "custom") {
      refreshVoice();
      return;
    }
    if (!result.models.length) {
      warning(
        "Couldn’t load the gateway catalog. Check the model ID or refresh.",
      );
    }
    populate(
      result.models.length ? result.models : [{ id: prefs.models.vercel }],
      true,
    );
    return;
  }
  if (localProviders.includes(id)) {
    $("localState").textContent = "Checking local services…";
    populate([]);
    $("modelList").replaceChildren(new Option("Looking for models…", ""));
    const result = await sky.invoke("localModels", id);
    if (ticket !== generation) return;
    localSpeech = result.speech;
    const mini = id === "minicpm";
    const models =
      mini && !result.error ? [prefs.models.minicpm] : result.models;
    $("localState").textContent =
      result.error ||
      (mini
        ? "Live server ready · On this computer"
        : result.speech
          ? "Whisper ready"
          : "Text only · Start Whisper to use voice");
    populate(
      models.map((id) => ({ id, audio: mini || localSpeech })),
      id === "ollama",
    );
    if (!models.length && id !== "ollama")
      $("modelList").replaceChildren(new Option("No model connected", ""));
    return;
  }
  populate([]);
  $("modelList").add(new Option("Checking available models…", ""));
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
        "No usable ChatGPT session detected. Enter a key above or select ChatGPT to sign in.";
      await loading;
      return;
    }
    $("account").textContent = list.length
      ? "Connected to ChatGPT"
      : reason || "Sign in to load your models.";
    $("login").hidden = !!list.length;
    if (!list.length) {
      $("modelList").replaceChildren(new Option("No available models", ""));
      return;
    }
  }
  if (id === "openrouter" && !list.length) {
    list = [{ id: prefs.defaults.openrouter, audio: true }];
    warning(
      "Could not load the OpenRouter catalog. Showing the default model.",
    );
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
  $("key").placeholder = "Key will be removed on save";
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
    prefs.platform === "darwin" ? "Accessibility" : "Desktop control";
  $("inputDetail").textContent = p.detail;
  $("screenDetail").textContent =
    p.screenDetail || "Read your screen to locate controls.";
  for (const name of ["input", "screen", "mic"]) {
    const ready = isReady(name, p[name]);
    const button = $(name + "Perm");
    button.disabled = ready || checking || p[name] === "restricted";
    button.textContent = ready
      ? "✓ Ready"
      : p[name] === "settings"
        ? "Settings ↗"
        : p[name] === "restricted"
          ? "Restricted"
          : p[name] === "help"
            ? "Setup ↗"
            : p[name] === "allow"
              ? "Allow ↗"
              : "Test";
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
      (name === "mic" ? "Microphone" : "Screen") +
        " access failed. " +
        message(e) +
        (prefs.platform === "darwin"
          ? " After granting access, quit and reopen Opensky."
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
  $("title").textContent = first ? "Welcome to Opensky" : "Opensky settings";
  $("subtitle").textContent = first
    ? "Choose a connection, then check access."
    : "Manage your connection and desktop access.";
  $("command").hidden = $("identity").hidden = true;
  $("settings").hidden = false;
  $("shortcut").textContent = prefs.shortcut;
  $("pointerMode").value = prefs.pointerMode;
  $("appVersion").textContent = "Opensky " + prefs.version;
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
    ? "Using " + ttsCred.env + " from environment."
    : ttsCred.saved
      ? "Bailian API key saved securely."
      : ttsCred.cli
        ? "Auto-detected API key from ~/.bailian/config.json."
        : "Enter your Bailian API key or log in with bailian CLI.";
  $("ttsTestStatus").textContent = "";
  tabs("Connection");
  sky.send("resize", document.querySelector("main").offsetHeight + 32);
  await loadProvider(false, first || reconnect);
}
$("back").onclick = closeSettings;
$("gear").onclick = () => openSettings();
$("testSpeech").onclick = async () => {
  $("ttsTestStatus").textContent = "Testing…";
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
    $("ttsTestStatus").textContent = "Playing sample…";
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
    !$("key").value.trim()
  ) {
    tabs("Connection");
    warning(
      "Enter your " + names[id] + " API key or choose another connection.",
    );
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
          : "Enter the API base URL.",
      );
      return;
    }
  }
  if (!modelId()) {
    tabs("Connection");
    warning("Choose a model first.");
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
