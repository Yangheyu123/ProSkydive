const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const { execFile: defaultExecFile } = require("node:child_process");
const { HttpConnectAgent } = require("./proxy-agent");

const REGION_MESSAGE =
  "当前代理出口地区不受 Gemini 支持（User location is not supported），正在切换备用网络通道；请将 Clash/代理规则中的 generativelanguage.googleapis.com 指向美/日/新/台自动节点组。";
const AUTH_MESSAGE =
  "Gemini API 密钥无效或无权限，请检查 Settings 中的 API Key。";
const QUOTA_MESSAGE = "Gemini API 请求过于频繁或配额已耗尽，请稍后再试。";
const SERVICE_MESSAGE = "Gemini 服务暂时不可用（503），正在重试…";
const TRANSIENT_MESSAGE = "网络连接异常，正在尝试切换代理通道…";
const NO_CHANNEL_MESSAGE =
  "未检测到可用网络通道，请确认 Clash/V2Ray 等代理客户端正在运行，或检查系统代理与防火墙设置。";
const MODELS_URL =
  "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1";
const REGISTRY_KEY =
  "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";
const PROXY_ENV_NAMES = [
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "ALL_PROXY",
  "all_proxy",
];
const DEFAULT_LOCAL_PORTS = [7897, 7890, 10809, 2080, 8118, 8888];
const TRANSIENT_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ECONNABORTED",
  "EPIPE",
  "EAI_AGAIN",
  "ENOTFOUND",
  "EHOSTUNREACH",
  "ENETUNREACH",
]);
const TRANSIENT_PATTERN =
  /econnreset|econnrefused|etimedout|econnaborted|epipe|enotfound|eai_again|ehostunreach|enetunreach|timed?\s*out|timeout|connect|1006/i;

function redactKey(text) {
  return String(text ?? "")
    .replace(/(^|[?&\s"'=])key=[^&\s"']+/gi, "$1key=***")
    .replace(/AIza[A-Za-z0-9_-]{8,}/g, "AIza***")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer ***");
}

function isTransientError(error) {
  if (!error) return false;
  if (
    error.code === 1006 ||
    error.closeCode === 1006 ||
    error.statusCode === 1006
  )
    return true;
  if (TRANSIENT_CODES.has(String(error.code || ""))) return true;
  return TRANSIENT_PATTERN.test(String(error.message || error.code || ""));
}

function classifyFailure(statusCode, body = "", err = null) {
  const text = String(body ?? "");
  const status = Number(statusCode);
  if (
    status === 400 &&
    /user location is not supported|user_location_invalid/i.test(text)
  )
    return { kind: "region", retryable: true, message: REGION_MESSAGE };
  if (status === 401 || status === 403)
    return { kind: "auth", retryable: false, message: AUTH_MESSAGE };
  if (status === 429)
    return { kind: "quota", retryable: false, message: QUOTA_MESSAGE };
  if (status === 503)
    return { kind: "service", retryable: true, message: SERVICE_MESSAGE };
  if (status === 1006 || isTransientError(err))
    return { kind: "transient", retryable: true, message: TRANSIENT_MESSAGE };
  const raw = text.trim() || String(err?.message || "");
  const detail = redactKey(raw).replace(/\s+/g, " ").trim().slice(0, 200);
  const scope = Number.isFinite(status) && status > 0 ? `HTTP ${status}` : "";
  const parts = [scope, detail].filter(Boolean).join("：");
  return {
    kind: "api",
    retryable: false,
    message: parts
      ? `Gemini API 请求失败（${parts}）。`
      : "Gemini API 请求失败。",
  };
}

function toHttpUrl(targetUrl) {
  return String(targetUrl || "")
    .replace(/^wss:/i, "https:")
    .replace(/^ws:/i, "http:");
}

function proxyFromSpec(spec) {
  if (typeof spec !== "string" || !spec.trim()) return null;
  const trimmed = spec.trim();
  try {
    const url = new URL(
      trimmed.includes("://") ? trimmed : `http://${trimmed}`,
    );
    if (!url.hostname || !url.port) return null;
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return {
      host: url.hostname,
      port: Number(url.port),
      protocol: url.protocol,
      auth:
        url.username || url.password
          ? `Basic ${Buffer.from(
              `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`,
            ).toString("base64")}`
          : "",
    };
  } catch {
    return null;
  }
}

function parseProxyList(text) {
  const specs = [];
  for (const part of String(text || "").split(/[;,]/)) {
    const entry = part.trim();
    if (!entry || /^direct$/i.test(entry)) continue;
    const match = /^(?:PROXY|HTTPS|HTTP|SOCKS[45]?)\s+(\S+)$/i.exec(entry);
    if (match) {
      if (/^socks/i.test(match[0])) continue;
      specs.push(match[1]);
      continue;
    }
    specs.push(entry);
  }
  return specs;
}

function matchesNoProxy(noProxy, httpUrl) {
  const entries = String(noProxy || "")
    .split(/[;,]/)
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (!entries.length) return false;
  let host = "";
  try {
    host = new URL(httpUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (!host) return false;
  return entries.some((entry) => {
    if (entry === "*") return true;
    const pattern = entry.replace(/:\d+$/, "").replace(/^\./, "");
    if (!pattern) return false;
    return host === pattern || host.endsWith(`.${pattern}`);
  });
}

function pickRegistryServer(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed) return null;
  if (!trimmed.includes("=")) return trimmed;
  const byProtocol = new Map();
  for (const part of trimmed.split(";")) {
    const index = part.indexOf("=");
    if (index < 1) continue;
    const address = part.slice(index + 1).trim();
    if (address)
      byProtocol.set(part.slice(0, index).trim().toLowerCase(), address);
  }
  return (
    byProtocol.get("https") ||
    byProtocol.get("http") ||
    [...byProtocol.values()][0] ||
    null
  );
}

function parseRegistryProxy(stdout) {
  let enabled = false;
  let server = "";
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const enable = /^\s*ProxyEnable\s+REG_DWORD\s+(0x[0-9a-f]+)\s*$/im.exec(
      line,
    );
    if (enable) enabled = Number.parseInt(enable[1], 16) === 1;
    const serverMatch = /^\s*ProxyServer\s+REG_SZ\s+(.+?)\s*$/im.exec(line);
    if (serverMatch) server = serverMatch[1];
  }
  if (!enabled || !server) return [];
  const spec = pickRegistryServer(server);
  return spec ? [spec] : [];
}

function readRegistryProxy(execFile = defaultExecFile) {
  if (typeof execFile !== "function") return Promise.resolve([]);
  return new Promise((resolve) => {
    try {
      execFile(
        "reg",
        ["query", REGISTRY_KEY],
        { timeout: 800, windowsHide: true },
        (error, stdout) => {
          if (error) return resolve([]);
          resolve(parseRegistryProxy(String(stdout || "")));
        },
      );
    } catch {
      resolve([]);
    }
  });
}

function connectCheck(candidate, timeoutMs = 2500) {
  return new Promise((resolve) => {
    const host = candidate?.host;
    const port = Number(candidate?.port);
    if (!host || !Number.isInteger(port) || port <= 0) {
      resolve({ ok: false, error: "Invalid proxy candidate." });
      return;
    }
    const started = Date.now();
    let settled = false;
    const socket = net.createConnection({ host, port });
    const finish = (ok, error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({
        ok,
        latencyMs: Date.now() - started,
        ...(error ? { error: redactKey(String(error.message || error)) } : {}),
      });
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false, Error("ETIMEDOUT")));
    socket.once("error", (error) => finish(false, error));
  });
}

function httpCheck(url, { headers = {}, timeoutMs = 5000, agent } = {}) {
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(url);
    } catch (error) {
      reject(error);
      return;
    }
    const transport = target.protocol === "http:" ? http : https;
    const request = transport.get(
      target,
      { headers, ...(agent ? { agent } : {}) },
      (response) => {
        const chunks = [];
        let size = 0;
        response.on("data", (chunk) => {
          size += chunk.length;
          if (size <= 65536) chunks.push(chunk);
        });
        response.on("end", () =>
          resolve({
            statusCode: response.statusCode,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        response.on("error", reject);
      },
    );
    request.setTimeout(timeoutMs, () => request.destroy(Error("ETIMEDOUT")));
    request.on("error", reject);
  });
}

function directCandidate() {
  return { type: "direct", id: "direct", source: "direct", label: "直连" };
}

async function collectCandidates({
  targetUrl,
  resolveProxy,
  env = process.env,
  platform = process.platform,
  execFile = defaultExecFile,
  probeLocalPorts = false,
  localPorts,
  connectCheck: probe = connectCheck,
} = {}) {
  const httpUrl = toHttpUrl(targetUrl);
  const candidates = [];
  const seen = new Set();
  const push = (candidate) => {
    if (!candidate || seen.has(candidate.id)) return;
    seen.add(candidate.id);
    candidates.push(candidate);
  };
  const pushSpec = (spec, source, label) => {
    const proxy = proxyFromSpec(spec);
    if (!proxy) return;
    push({
      type: "proxy",
      id: `${proxy.host}:${proxy.port}`,
      host: proxy.host,
      port: proxy.port,
      protocol: proxy.protocol,
      ...(proxy.auth ? { auth: proxy.auth } : {}),
      source,
      label,
    });
  };
  if (typeof resolveProxy === "function" && httpUrl) {
    try {
      const entries = parseProxyList(await resolveProxy(httpUrl));
      entries.forEach((spec, index) =>
        pushSpec(
          spec,
          "electron",
          entries.length > 1
            ? `Electron 系统代理 #${index + 1}`
            : "Electron 系统代理",
        ),
      );
    } catch {}
  }
  if (platform === "win32") {
    for (const spec of await readRegistryProxy(execFile))
      pushSpec(spec, "registry", "Windows 系统代理");
  }
  if (!matchesNoProxy(env?.NO_PROXY || env?.no_proxy, httpUrl)) {
    for (const name of PROXY_ENV_NAMES) {
      const value = env?.[name];
      if (typeof value !== "string" || !value.trim()) continue;
      pushSpec(value, "env", "环境变量代理");
    }
  }
  if (probeLocalPorts) {
    const ports =
      Array.isArray(localPorts) && localPorts.length
        ? localPorts
        : DEFAULT_LOCAL_PORTS;
    const probes = await Promise.all(
      ports.map((port) => probe({ host: "127.0.0.1", port }, 250)),
    );
    probes.forEach((result, index) => {
      if (result?.ok)
        pushSpec(
          `127.0.0.1:${ports[index]}`,
          "local",
          `本地代理 :${ports[index]}`,
        );
    });
  }
  push(directCandidate());
  return candidates;
}

class NetworkGuard {
  constructor(options = {}) {
    this.now = options.now || Date.now;
    this.lastGoodTtl = options.lastGoodTtl ?? 30000;
    this.regionBlockMs = options.regionBlockMs ?? 600000;
    this.transientBlockMs = options.transientBlockMs ?? 15000;
    this.lastGood = null;
    this.blacklist = new Map();
  }

  markSuccess(candidate) {
    if (!candidate) return;
    this.blacklist.delete(candidate.id);
    this.lastGood = { candidate, at: this.now() };
  }

  markFailure(candidate, kind) {
    if (!candidate) return;
    if (this.lastGood?.candidate.id === candidate.id) this.lastGood = null;
    const wait =
      kind === "region"
        ? this.regionBlockMs
        : kind === "transient"
          ? this.transientBlockMs
          : 0;
    if (wait > 0)
      this.blacklist.set(candidate.id, {
        until: this.now() + wait,
        reason: kind,
      });
  }

  reset() {
    this.lastGood = null;
    this.blacklist.clear();
  }

  async pickCandidates(targetUrl, options = {}) {
    const now = this.now();
    for (const [id, entry] of this.blacklist) {
      if (entry.until <= now) this.blacklist.delete(id);
    }
    const excluded = new Set(options.excludeIds || []);
    const candidates = await collectCandidates({
      targetUrl,
      resolveProxy: options.resolveProxy,
      env: options.env,
      platform: options.platform,
      execFile: options.execFile,
      probeLocalPorts: options.probeLocalPorts,
      localPorts: options.localPorts,
      connectCheck: options.connectCheck,
    });
    const picked = [];
    const seen = new Set();
    const lastGood = this.lastGood;
    if (
      lastGood &&
      now - lastGood.at <= this.lastGoodTtl &&
      !excluded.has(lastGood.candidate.id) &&
      !this.blacklist.has(lastGood.candidate.id)
    ) {
      picked.push(lastGood.candidate);
      seen.add(lastGood.candidate.id);
    }
    for (const candidate of candidates) {
      if (seen.has(candidate.id)) continue;
      if (excluded.has(candidate.id)) continue;
      if (this.blacklist.has(candidate.id)) continue;
      picked.push(candidate);
      seen.add(candidate.id);
    }
    if (!seen.has("direct")) picked.push(directCandidate());
    return picked;
  }

  createAgentForCandidate(candidate, options = {}) {
    if (!candidate || candidate.type !== "proxy") return undefined;
    return new HttpConnectAgent(
      {
        host: candidate.host,
        port: candidate.port,
        auth: candidate.auth || "",
      },
      { connectTimeout: options.connectTimeout || 5000 },
    );
  }

  async pickProxyAgent(targetUrl, options = {}) {
    const candidates = await this.pickCandidates(targetUrl, options);
    const candidate = candidates[0];
    return {
      agent: this.createAgentForCandidate(candidate, options),
      candidate,
      candidates,
    };
  }

  async diagnose({
    targetUrl,
    resolveProxy,
    env,
    platform,
    execFile,
    apiKey,
    direct,
    connectTimeout = 3000,
    httpTimeout = 5000,
    connectCheck: probe = connectCheck,
    httpCheck: checkHttp = httpCheck,
  } = {}) {
    const candidates = await collectCandidates({
      targetUrl,
      resolveProxy,
      env,
      platform,
      execFile,
    });
    const results = await Promise.all(
      candidates.map(async (candidate) => {
        const base = {
          id: candidate.id,
          type: candidate.type,
          source: candidate.source,
          label: candidate.label,
        };
        if (direct && apiKey && typeof checkHttp === "function") {
          try {
            const response = await checkHttp(MODELS_URL, {
              headers: { "x-goog-api-key": apiKey },
              timeoutMs: httpTimeout,
              ...(candidate.type === "proxy"
                ? {
                    agent: this.createAgentForCandidate(candidate, {
                      connectTimeout,
                    }),
                  }
                : {}),
            });
            const verdict = classifyFailure(response.statusCode, response.body);
            const ok = response.statusCode >= 200 && response.statusCode < 300;
            return {
              ...base,
              ok,
              ...(ok ? {} : { kind: verdict.kind, message: verdict.message }),
            };
          } catch (error) {
            const verdict = classifyFailure(null, "", error);
            return {
              ...base,
              ok: false,
              kind: verdict.kind,
              message: verdict.message,
            };
          }
        }
        if (candidate.type !== "proxy") {
          const url = new URL(toHttpUrl(targetUrl || MODELS_URL));
          const result = await probe(
            {
              host: url.hostname,
              port: Number(url.port) || (url.protocol === "https:" ? 443 : 80),
            },
            connectTimeout,
          );
          if (result?.ok)
            return {
              ...base,
              ok: true,
              ...(Number.isFinite(result.latencyMs)
                ? { latencyMs: result.latencyMs }
                : {}),
            };
          return {
            ...base,
            ok: false,
            kind: "transient",
            message: redactKey(result?.error || "Direct connection failed."),
          };
        }
        const result = await probe(candidate, connectTimeout);
        if (result?.ok)
          return {
            ...base,
            ok: true,
            ...(Number.isFinite(result.latencyMs)
              ? { latencyMs: result.latencyMs }
              : {}),
          };
        return {
          ...base,
          ok: false,
          kind: "transient",
          message: redactKey(result?.error || "Proxy CONNECT failed."),
        };
      }),
    );
    const ok = results.some((result) => result.ok);
    const regionHit = results.find((result) => result.kind === "region");
    const authHit = results.find((result) => result.kind === "auth");
    let advice;
    if (regionHit) advice = REGION_MESSAGE;
    else if (!ok) advice = NO_CHANNEL_MESSAGE;
    else
      advice = `可用通道：${results
        .filter((result) => result.ok)
        .map((result) => result.label)
        .join("、")}。`;
    if (authHit && !regionHit) advice += ` ${AUTH_MESSAGE}`;
    return { ok, candidates: results, advice };
  }
}

const guard = new NetworkGuard();

module.exports = {
  redactKey,
  classifyFailure,
  collectCandidates,
  NetworkGuard,
  connectCheck,
  httpCheck,
  DEFAULT_LOCAL_PORTS,
  REGION_MESSAGE,
  guard,
  default: guard,
};
