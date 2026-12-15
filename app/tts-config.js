const fs = require("fs");
const os = require("os");
const path = require("path");

const ttsDefaults = {
  enabled: false,
  model: "cosyvoice-v3-flash",
  voice: "longanyang",
  region: "cn-beijing",
  workspaceId: "",
  endpoint: "",
  format: "pcm",
  sampleRate: 24000,
  stream: true,
  volume: 50,
  rate: 1.0,
  echoGuardMs: 420,
};

const regions = new Set(["cn-beijing", "ap-southeast-1"]);
const workspacePattern = /^[A-Za-z0-9_-]{1,64}$/;
const publicEndpoints = {
  "cn-beijing": "wss://dashscope.aliyuncs.com/api-ws/v1/inference",
  "ap-southeast-1": "wss://dashscope-intl.aliyuncs.com/api-ws/v1/inference",
};

function defaultBailianConfigPath() {
  return path.join(os.homedir(), ".bailian", "config.json");
}

function readBailianCli(configPath = defaultBailianConfigPath()) {
  try {
    if (!configPath || !fs.existsSync(configPath)) return null;
    const raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
    if (!raw || typeof raw !== "object") return null;
    const apiKey =
      (typeof raw.api_key === "string" && raw.api_key.trim()) ||
      (typeof raw.apiKey === "string" && raw.apiKey.trim()) ||
      (typeof raw.profiles?.default?.api_key === "string" &&
        raw.profiles.default.api_key.trim()) ||
      (typeof raw.default?.apiKey === "string" && raw.default.apiKey.trim()) ||
      "";
    const region =
      (typeof raw.console_region === "string" &&
        regions.has(raw.console_region.trim()) &&
        raw.console_region.trim()) ||
      (typeof raw.aliyun_oauth?.console_region === "string" &&
        regions.has(raw.aliyun_oauth.console_region.trim()) &&
        raw.aliyun_oauth.console_region.trim()) ||
      "";
    return {
      apiKey,
      region,
      baseUrl: typeof raw.base_url === "string" ? raw.base_url.trim() : "",
    };
  } catch {
    return null;
  }
}

function cleanString(value, fallback = "") {
  return typeof value === "string" ? value.trim() : fallback;
}

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function normalizeEndpoint(raw) {
  const text = cleanString(raw);
  if (!text) return "";
  const url = URL.parse(text);
  if (
    !url ||
    url.protocol !== "wss:" ||
    url.username ||
    url.password ||
    url.hash
  ) {
    throw new Error(
      "TTS endpoint must be a valid wss:// URL without credentials.",
    );
  }
  return url.href;
}

function resolveTtsConfig(
  config = {},
  env = process.env,
  bailianConfigPath = defaultBailianConfigPath(),
) {
  const saved =
    config && typeof config.tts === "object" && config.tts ? config.tts : {};
  const cli = readBailianCli(bailianConfigPath);
  const regionCandidate =
    cleanString(env.OPENSKY_TTS_REGION) ||
    cleanString(saved.region) ||
    (cli && cli.region) ||
    ttsDefaults.region;
  const region = regions.has(regionCandidate)
    ? regionCandidate
    : ttsDefaults.region;
  const workspaceId =
    cleanString(env.OPENSKY_TTS_WORKSPACE_ID) || cleanString(saved.workspaceId);
  const endpoint =
    cleanString(env.OPENSKY_TTS_ENDPOINT) || cleanString(saved.endpoint);
  return {
    enabled: Boolean(saved.enabled),
    model:
      cleanString(env.OPENSKY_TTS_MODEL) ||
      cleanString(saved.model) ||
      ttsDefaults.model,
    voice:
      cleanString(env.OPENSKY_TTS_VOICE) ||
      cleanString(saved.voice) ||
      ttsDefaults.voice,
    region,
    workspaceId,
    endpoint,
    format: "pcm",
    sampleRate: ttsDefaults.sampleRate,
    stream: saved.stream !== false,
    volume: Math.round(clampNumber(saved.volume, 0, 100, ttsDefaults.volume)),
    rate: Number(
      clampNumber(saved.rate, 0.5, 2.0, ttsDefaults.rate).toFixed(2),
    ),
    echoGuardMs: Math.round(
      clampNumber(saved.echoGuardMs, 150, 1500, ttsDefaults.echoGuardMs),
    ),
  };
}

function ttsEndpoint(cfg = {}) {
  const custom = normalizeEndpoint(cfg.endpoint);
  if (custom) return custom;
  const region = regions.has(cfg.region) ? cfg.region : ttsDefaults.region;
  const workspaceId = cleanString(cfg.workspaceId);
  if (workspaceId) {
    if (!workspacePattern.test(workspaceId)) {
      throw new Error(
        "Workspace ID may only contain letters, numbers, hyphens and underscores.",
      );
    }
    return `wss://${workspaceId}.${region}.maas.aliyuncs.com/api-ws/v1/inference`;
  }
  return publicEndpoints[region];
}

function readTtsKey(
  config = {},
  storage,
  env = process.env,
  bailianConfigPath = defaultBailianConfigPath(),
) {
  const envKey = cleanString(env.DASHSCOPE_API_KEY);
  if (envKey) return envKey;
  if (config.ttsSecret && storage?.isEncryptionAvailable?.()) {
    try {
      const decrypted = storage
        .decryptString(Buffer.from(config.ttsSecret, "base64"))
        .trim();
      if (decrypted) return decrypted;
    } catch {
      // Ignore unreadable secret and fall through to CLI config.
    }
  }
  const cli = readBailianCli(bailianConfigPath);
  return cli?.apiKey || "";
}

function ttsSettings(
  config = {},
  env = process.env,
  bailianConfigPath = defaultBailianConfigPath(),
) {
  const resolved = resolveTtsConfig(config, env, bailianConfigPath);
  const envKey = cleanString(env.DASHSCOPE_API_KEY);
  const cli = readBailianCli(bailianConfigPath);
  return {
    ...resolved,
    credentials: {
      saved: Boolean(config.ttsSecret),
      env: envKey ? "DASHSCOPE_API_KEY" : null,
      cli: Boolean(cli?.apiKey),
    },
  };
}

function saveTtsConfig(
  config = {},
  prefs = {},
  storage,
  env = process.env,
  bailianConfigPath = defaultBailianConfigPath(),
) {
  if (!prefs || typeof prefs !== "object") return { ...config };
  const next = { ...config };
  const current = resolveTtsConfig(config, env, bailianConfigPath);
  const enabled =
    prefs.enabled !== undefined ? Boolean(prefs.enabled) : current.enabled;
  const regionCandidate = cleanString(prefs.region) || current.region;
  if (!regions.has(regionCandidate)) {
    throw new Error("Choose Beijing or Singapore as the Bailian TTS region.");
  }
  const workspaceId =
    prefs.workspaceId !== undefined
      ? cleanString(prefs.workspaceId)
      : current.workspaceId;
  if (workspaceId && !workspacePattern.test(workspaceId)) {
    throw new Error(
      "Workspace ID may only contain letters, numbers, hyphens and underscores.",
    );
  }
  const endpoint =
    prefs.endpoint !== undefined
      ? normalizeEndpoint(prefs.endpoint)
      : current.endpoint;
  const model = cleanString(prefs.model) || current.model || ttsDefaults.model;
  const voice = cleanString(prefs.voice) || current.voice || ttsDefaults.voice;
  const envKey = cleanString(env.DASHSCOPE_API_KEY);
  const enteredKey = cleanString(prefs.apiKey);
  if (enteredKey && envKey) {
    throw new Error("DASHSCOPE_API_KEY is already set in the environment.");
  }
  if (prefs.clearApiKey) delete next.ttsSecret;
  if (enteredKey) {
    const backend = storage?.getSelectedStorageBackend?.();
    if (!storage?.isEncryptionAvailable?.() || backend === "basic_text") {
      throw new Error(
        "Unlock the system key store to save a Bailian API key, or set DASHSCOPE_API_KEY.",
      );
    }
    next.ttsSecret = storage.encryptString(enteredKey).toString("base64");
  }
  next.tts = {
    enabled,
    model,
    voice,
    region: regionCandidate,
    workspaceId,
    endpoint,
    format: "pcm",
    sampleRate: ttsDefaults.sampleRate,
    stream: prefs.stream !== undefined ? Boolean(prefs.stream) : current.stream,
    volume: Math.round(
      clampNumber(prefs.volume ?? current.volume, 0, 100, ttsDefaults.volume),
    ),
    rate: Number(
      clampNumber(
        prefs.rate ?? current.rate,
        0.5,
        2.0,
        ttsDefaults.rate,
      ).toFixed(2),
    ),
    echoGuardMs: Math.round(
      clampNumber(
        prefs.echoGuardMs ?? current.echoGuardMs,
        150,
        1500,
        ttsDefaults.echoGuardMs,
      ),
    ),
  };
  if (enabled) {
    ttsEndpoint(next.tts);
    const hasKey = Boolean(
      envKey || next.ttsSecret || readBailianCli(bailianConfigPath)?.apiKey,
    );
    if (!hasKey) {
      throw new Error(
        "Add a Bailian API key, set DASHSCOPE_API_KEY, or log in with bailian CLI first.",
      );
    }
  }
  return next;
}

module.exports = {
  ttsDefaults,
  readBailianCli,
  resolveTtsConfig,
  ttsEndpoint,
  readTtsKey,
  ttsSettings,
  saveTtsConfig,
};
