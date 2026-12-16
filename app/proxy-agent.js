const http = require("node:http");
const https = require("node:https");
const tls = require("node:tls");

function normalizeProxyCandidate(candidate) {
  try {
    const url = new URL(
      candidate.includes("://") ? candidate : "http://" + candidate,
    );
    if (!url.hostname || !url.port) return null;
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return {
      host: url.hostname,
      port: Number(url.port),
      auth:
        url.username || url.password
          ? "Basic " +
            Buffer.from(
              `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`,
            ).toString("base64")
          : "",
    };
  } catch {
    return null;
  }
}

// Parses a direct proxy spec, a PAC result list (PROXY / HTTPS entries) or a
// Windows registry proxy string. SOCKS entries are skipped because HttpConnect
// only tunnels through HTTP proxies.
function parseProxySpec(spec) {
  if (typeof spec !== "string" || !spec.trim()) return null;
  const trimmed = spec.trim();
  if (/^DIRECT$/i.test(trimmed)) return null;
  const entries = trimmed
    .split(";")
    .map((entry) => entry.trim())
    .filter(Boolean);
  for (const entry of entries) {
    const pac = /^(PROXY|HTTP|HTTPS)\s+(\S+)$/i.exec(entry);
    if (pac) {
      const parsed = normalizeProxyCandidate(pac[2]);
      if (parsed) return parsed;
      continue;
    }
    if (/^(SOCKS[45]?|DIRECT)\b/i.test(entry)) continue;
    const registry = /^(https?)=(.+)$/i.exec(entry);
    if (registry) {
      const parsed = normalizeProxyCandidate(registry[2]);
      if (parsed) return parsed;
      continue;
    }
    if (/^[A-Z]+\s+/.test(entry)) continue;
    const parsed = normalizeProxyCandidate(entry);
    if (parsed) return parsed;
  }
  return null;
}

class HttpConnectAgent extends https.Agent {
  constructor(proxy, options = {}) {
    super({ keepAlive: false });
    this.proxy = proxy;
    this.connectTimeout = Number.isFinite(options.connectTimeout)
      ? Math.max(50, options.connectTimeout)
      : 8000;
  }

  createConnection(options, callback) {
    const targetHost = options.host || options.hostname;
    const targetPort = options.port || 443;
    const headers = { Host: `${targetHost}:${targetPort}` };
    if (this.proxy.auth) headers["Proxy-Authorization"] = this.proxy.auth;
    const req = http.request({
      host: this.proxy.host,
      port: this.proxy.port,
      method: "CONNECT",
      path: `${targetHost}:${targetPort}`,
      headers,
    });
    let done = false;
    let timer = null;
    const clear = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    const finish = (err, socket) => {
      if (done) return;
      done = true;
      clear();
      callback(err, socket);
    };
    timer = setTimeout(() => {
      const error = Error("Proxy CONNECT timed out.");
      error.code = "ETIMEDOUT";
      req.destroy(error);
      finish(error);
    }, this.connectTimeout);
    if (timer.unref) timer.unref();
    req.once("connect", (res, socket) => {
      clear();
      if (res.statusCode !== 200) {
        socket.destroy();
        finish(new Error(`Proxy CONNECT failed (${res.statusCode}).`));
        return;
      }
      const tlsSocket = tls.connect({
        socket,
        servername: options.servername || targetHost,
      });
      finish(null, tlsSocket);
    });
    req.once("error", (err) => finish(err));
    req.once("close", () => {
      if (!done)
        finish(
          Object.assign(Error("Proxy CONNECT closed."), { code: "ECONNRESET" }),
        );
    });
    req.end();
  }
}

function envProxySpec(env = {}) {
  return (
    env.HTTPS_PROXY ||
    env.https_proxy ||
    env.HTTP_PROXY ||
    env.http_proxy ||
    env.ALL_PROXY ||
    env.all_proxy ||
    ""
  );
}

async function resolveProxyAgent(targetUrl, resolveProxy, env = process.env) {
  let proxy = null;
  if (typeof resolveProxy === "function") {
    try {
      const httpUrl = targetUrl
        .replace(/^wss:/i, "https:")
        .replace(/^ws:/i, "http:");
      proxy = parseProxySpec(await resolveProxy(httpUrl));
    } catch {}
  }
  if (!proxy) proxy = parseProxySpec(envProxySpec(env));
  return proxy ? new HttpConnectAgent(proxy) : undefined;
}

module.exports = {
  parseProxySpec,
  HttpConnectAgent,
  resolveProxyAgent,
};
