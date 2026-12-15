const http = require("node:http");
const https = require("node:https");
const tls = require("node:tls");

function parseProxySpec(spec) {
  if (typeof spec !== "string" || !spec.trim()) return null;
  const trimmed = spec.trim();
  const match = /(?:^|;\s*)(?:HTTPS?|PROXY)\s+([^;\s]+)/i.exec(trimmed);
  const candidate = match ? "http://" + match[1] : trimmed;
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

class HttpConnectAgent extends https.Agent {
  constructor(proxy) {
    super({ keepAlive: false });
    this.proxy = proxy;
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
    const finish = (err, socket) => {
      if (done) return;
      done = true;
      callback(err, socket);
    };
    req.once("connect", (res, socket) => {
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
    req.end();
  }
}

async function resolveProxyAgent(targetUrl, resolveProxy, env = process.env) {
  const envSpec =
    env.HTTPS_PROXY ||
    env.https_proxy ||
    env.HTTP_PROXY ||
    env.http_proxy ||
    env.ALL_PROXY ||
    "";
  let proxy = parseProxySpec(envSpec);
  if (!proxy && typeof resolveProxy === "function") {
    try {
      const httpUrl = targetUrl
        .replace(/^wss:/i, "https:")
        .replace(/^ws:/i, "http:");
      const resolved = await resolveProxy(httpUrl);
      proxy = parseProxySpec(resolved);
    } catch {}
  }
  return proxy ? new HttpConnectAgent(proxy) : undefined;
}

module.exports = { parseProxySpec, HttpConnectAgent, resolveProxyAgent };
