const { languageCode } = require("./languages");
const { localModel, studioId } = require("./local-services");
const { normalizeBaseUrl } = require("./gateway-url");
const { readBailianCli } = require("./tts-config");
const names = {
  bailian: "阿里云百炼全双工",
  api: "OpenAI",
  vercel: "Vercel AI Gateway",
  custom: "OpenAI-compatible API",
  openrouter: "OpenRouter",
  routerlive: "OpenRouter",
  gemini: "Google Gemini",
};
const slots = {
  bailian: "bailianSecret",
  api: "secret",
  vercel: "gatewaySecret",
  custom: "customSecret",
  openrouter: "routerSecret",
  routerlive: "routerSecret",
  gemini: "geminiSecret",
};
const variables = {
  bailian: "DASHSCOPE_API_KEY",
  api: "OPENAI_API_KEY",
  vercel: "AI_GATEWAY_API_KEY",
  custom: "OPENSKY_CUSTOM_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  routerlive: "OPENROUTER_API_KEY",
  gemini: "GEMINI_API_KEY",
};
const liveModels = {
  bailian: [
    "qwen3.8-omni-flash-realtime",
    "qwen3.5-omni-plus-realtime",
    "qwen3.5-omni-flash-realtime",
  ],
  gemini: ["gemini-4-live", "gemini-3.8-live"],
  routerlive: ["google/gemini-3.8-live"],
};
const defaults = {
  bailian: liveModels.bailian[0],
  api: "gpt-realtime-2.1",
  vercel: "google/gemini-4-neon-fast",
  custom: "",
  openrouter: "google/gemini-4-neon",
  gemini: liveModels.gemini[0],
  routerlive: liveModels.routerlive[0],
  ollama: "qwen3-vl:2b-instruct",
  studio: "",
  minicpm: "MiniCPM-o 4.5",
  chatgpt: "",
};

const BAILIAN_VISION_MODEL = "qwen3-vl-plus";
function isBailianUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return (
      host === "dashscope.aliyuncs.com" ||
      host === "dashscope-intl.aliyuncs.com" ||
      host.endsWith(".dashscope.aliyuncs.com") ||
      host.endsWith(".maas.aliyuncs.com")
    );
  } catch {
    return false;
  }
}
function bailianBaseUrl(cli, region) {
  const fallback =
    region === "ap-southeast-1"
      ? "https://dashscope-intl.aliyuncs.com/compatible-mode/v1"
      : "https://dashscope.aliyuncs.com/compatible-mode/v1";
  const raw = cli?.baseUrl;
  if (!raw || !isBailianUrl(raw)) return fallback;
  try {
    const url = new URL(raw);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return fallback;
    const normalized = normalizeBaseUrl(raw);
    if (url.pathname.replace(/\/+$/, "")) return normalized;
    const host = url.hostname.toLowerCase();
    return (
      normalized + (host.startsWith("coding.") ? "/v1" : "/compatible-mode/v1")
    );
  } catch {
    return fallback;
  }
}
// Keep an explicit choice, including a subscription or local model, across launches.
function availableKey(config, env = process.env) {
  return ["gemini", "api", "openrouter", "vercel"].find(
    (id) => env[variables[id]] || config[slots[id]],
  );
}
function modelSettings(config, env = process.env) {
  return {
    ...defaults,
    ollama: config.model || defaults.ollama,
    api: env.OPENSKY_MODEL || defaults.api,
    ...config.models,
  };
}
// A custom key only applies to its configured root, including any tenant path.
function customEnvRoot(env) {
  if (!env.OPENSKY_CUSTOM_API_KEY || !env.OPENSKY_CUSTOM_BASE_URL) return "";
  try {
    return normalizeBaseUrl(env.OPENSKY_CUSTOM_BASE_URL);
  } catch {
    return "";
  }
}
function activeVariable(id, config, env) {
  if (
    id === "custom" &&
    (!config.customBaseUrl || config.customBaseUrl !== customEnvRoot(env))
  )
    return null;
  return env[variables[id]] ? variables[id] : null;
}
function credentials(config, env = process.env) {
  const result = Object.fromEntries(
    Object.keys(slots).map((id) => [
      id,
      {
        saved: Boolean(config[slots[id]]),
        env: activeVariable(id, config, env),
      },
    ]),
  );
  result.bailian.cli = Boolean(readBailianCli()?.apiKey);
  result.custom.envBaseUrl = customEnvRoot(env);
  result.custom.cli = Boolean(
    isBailianUrl(config.customBaseUrl) && readBailianCli()?.apiKey,
  );
  return result;
}
function readKey(id, config, storage, env = process.env) {
  if (!Object.hasOwn(slots, id)) return null;
  const variable = activeVariable(id, config, env);
  if (variable) return env[variable];
  const value = config[slots[id]];
  if (!value) {
    if (id === "bailian" && !env.DASHSCOPE_API_KEY)
      return readBailianCli()?.apiKey || "";
    if (
      id === "custom" &&
      !env.OPENSKY_CUSTOM_API_KEY &&
      isBailianUrl(config.customBaseUrl)
    )
      return readBailianCli()?.apiKey || "";
    return "";
  }
  const secret = storage.decryptString(Buffer.from(value, "base64"));
  if (id !== "custom") return secret;
  // Also check at use time in case the preferences file was edited directly.
  const prefix = config.customBaseUrl + "\n";
  return secret.startsWith(prefix) ? secret.slice(prefix.length) : "";
}

function validModel(id, model) {
  if (typeof model !== "string") return false;
  if (id === "studio") return studioId(model);
  if (id === "minicpm") return model === defaults.minicpm;
  // A custom ID is sent as a JSON string. Gateways can use names like @org/model+vision.
  if (id === "custom")
    return !!model.trim() && /^[^\p{Cc}]{1,256}$/u.test(model);
  return /^[~a-zA-Z0-9._:/-]{1,160}$/.test(model);
}
function preferencesPrompt(preferences) {
  const text = typeof preferences === "string" ? preferences.trim() : "";
  return text ? "Preferences: " + text : "";
}
function saveConfig(config, prefs, storage, env = process.env) {
  const { provider: id, model, key, remove } = prefs;
  if (!Object.hasOwn(defaults, id)) throw Error("Unknown connection.");
  if (!validModel(id, model)) throw Error("Choose a model first.");
  if (id === "ollama" && !localModel(model))
    throw Error("Use a locally installed model.");
  if (liveModels[id] && !liveModels[id].includes(model))
    throw Error("Select a supported Gemini Live model.");
  const next = {
    ...config,
    provider: id,
    models: { ...config.models, [id]: model },
    slow: !!prefs.slow,
    localVoice:
      id === "chatgpt" && typeof prefs.localVoice === "boolean"
        ? prefs.localVoice
        : !!config.localVoice,
    speed:
      id === "chatgpt"
        ? ["priority", "ultrafast"].includes(prefs.speed)
          ? prefs.speed
          : ""
        : config.speed,
    language: languageCode(prefs.language ?? config.language),
    preferences:
      typeof prefs.preferences === "string"
        ? prefs.preferences.slice(0, 3000)
        : "",
    onboarded: true,
    autoListen: !!prefs.autoListen,
  };
  if (id === "custom") {
    next.customBaseUrl = normalizeBaseUrl(prefs.baseUrl);
    if (config.customBaseUrl !== next.customBaseUrl) {
      delete next[slots.custom];
      if (config.customBaseUrl) next.autoListen = false;
    }
  }
  if (slots[id]) {
    const slot = slots[id];
    if (remove) delete next[slot];
    if (key) {
      if (activeVariable(id, next, env))
        throw Error("The environment key is active.");
      if (id !== "vercel" && id !== "custom" && /^vck[_-]/.test(key))
        throw Error("Choose Vercel AI Gateway for this key.");
      if (id === "vercel" && /^(sk-|AIza|AQ\.|vcp_)/.test(key))
        throw Error("Use a Vercel AI Gateway API key.");
      if (id === "api" && key.startsWith("sk-or-"))
        throw Error("Choose OpenRouter for this key.");
      if (slot === "routerSecret" && !key.startsWith("sk-or-"))
        throw Error("Use an OpenRouter key beginning with sk-or-.");
      if (id === "gemini" && key.startsWith("sk-"))
        throw Error("Use a Gemini API key from Google AI Studio.");
      if (id === "api" && /^(AIza|AQ\.)/.test(key))
        throw Error("Choose Gemini Live · Google for this key.");
      if (
        !storage.isEncryptionAvailable() ||
        (typeof storage.getSelectedStorageBackend === "function" &&
          storage.getSelectedStorageBackend() === "basic_text")
      )
        throw Error(
          id === "custom"
            ? "Unlock the system key store or set both OPENSKY_CUSTOM_BASE_URL and OPENSKY_CUSTOM_API_KEY."
            : "Unlock the system key store or set " + variables[id] + ".",
        );
      const secret = id === "custom" ? next.customBaseUrl + "\n" + key : key;
      next[slot] = storage.encryptString(secret).toString("base64");
    }
    if (
      id !== "custom" &&
      !env[variables[id]] &&
      !next[slot] &&
      !(id === "bailian" && readBailianCli()?.apiKey) &&
      !remove
    )
      throw Error("Enter your " + names[id] + " API key.");
    if (remove && !key) next.autoListen = false;
  }
  return next;
}
function codexModels(data) {
  return data
    .filter((m) => m.inputModalities?.includes("image") && !m.hidden)
    .map((m) => ({
      id: m.model,
      audio: m.inputModalities.includes("audio"),
      preferred: !!m.isDefault,
      tiers: (m.serviceTiers || [])
        .filter((t) => ["priority", "ultrafast"].includes(t.id))
        .map((t) => ({ id: t.id, name: t.name })),
    }))
    .sort(
      (a, b) =>
        Number(b.audio) - Number(a.audio) ||
        Number(b.preferred) - Number(a.preferred),
    );
}
function routerModels(data) {
  return data
    .filter(
      (m) =>
        m.architecture?.input_modalities?.includes("image") &&
        m.supported_parameters?.includes("tools") &&
        !m.id.endsWith(":batch"),
    )
    .map((m) => ({
      id: m.id,
      audio: m.architecture.input_modalities.includes("audio"),
    }))
    .sort(
      (a, b) => Number(b.audio) - Number(a.audio) || a.id.localeCompare(b.id),
    );
}
function applyBailianDefaults(cfg, env = process.env, cli = readBailianCli()) {
  if (env.OPENSKY_SKIP_BAILIAN_AUTO === "1") return cfg;
  if (process.argv.some((a) => a.includes("smoke.js"))) return cfg;
  if (cfg.provider || cfg.onboarded || availableKey(cfg, env)) {
    if (
      cli?.apiKey &&
      cfg.provider === "custom" &&
      isBailianUrl(cfg.customBaseUrl) &&
      cfg.models?.custom === "qwen-vl-max"
    )
      return {
        ...cfg,
        models: { ...cfg.models, custom: BAILIAN_VISION_MODEL },
      };
    return cfg;
  }
  if (!cli?.apiKey) return cfg;
  const region = cli.region || "cn-beijing";
  return {
    ...cfg,
    provider: "bailian",
    customBaseUrl: bailianBaseUrl(cli, region),
    models: {
      ...(cfg.models || {}),
      bailian: defaults.bailian,
      custom: BAILIAN_VISION_MODEL,
    },
    language: "zh",
    onboarded: true,
    tts: {
      ...(cfg.tts || {}),
      enabled: true,
      model: "cosyvoice-v3-flash",
      voice: "longanyang",
      region,
      stream: true,
    },
  };
}
module.exports = {
  isBailianUrl,
  applyBailianDefaults,
  availableKey,
  modelSettings,
  credentials,
  readKey,
  preferencesPrompt,
  saveConfig,
  codexModels,
  routerModels,
  liveModels,
  defaults,
};
