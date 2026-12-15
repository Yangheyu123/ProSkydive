#!/usr/bin/env node
// End-to-end acceptance for ProSkydive's four core loops:
// local Whisper STT, Chinese zero-token fast path, Bailian CosyVoice TTS and
// Bailian VLM. Never prints any API key.
const fs = require("node:fs");
const path = require("node:path");

const app = path.resolve(__dirname, "../app");
const localServices = require(path.join(app, "local-services"));
const commands = require(path.join(app, "commands"));
const ttsConfig = require(path.join(app, "tts-config"));
const { BailianTts } = require(path.join(app, "bailian-tts"));
const providers = require(path.join(app, "providers"));
const { normalizeBaseUrl } = require(path.join(app, "gateway-url"));
const { instructions } = require(path.join(app, "realtime"));

const MINIMAL_JPEG_BASE64 =
  "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAgACADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD9U6KKKACiiigAooooAKKKKAP/2Q==";

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const match = /^--(model|base-url)(?:=(.*))?$/.exec(arg);
    if (!match) continue;
    const key = match[1] === "base-url" ? "baseUrl" : "model";
    if (match[2] !== undefined) out[key] = match[2];
    else if (i + 1 < argv.length) out[key] = argv[++i];
  }
  return out;
}

function pcm16SilenceWav(seconds = 1, sampleRate = 16000) {
  const samples = Math.round(seconds * sampleRate);
  const dataBytes = samples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  return buf;
}

const elapsed = (start) => Math.round(performance.now() - start);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function whisperCheck() {
  const base = localServices.endpoint("whisper");
  const healthRes = await fetch(base + "/health", {
    redirect: "error",
    signal: AbortSignal.timeout(4000),
  });
  if (!healthRes.ok) throw Error("health returned HTTP " + healthRes.status);
  const health = await healthRes.json();
  if (health?.status !== "ok")
    throw Error("health status is " + JSON.stringify(health?.status));

  const wav = pcm16SilenceWav(1, 16000);
  const dataUrl = "data:audio/wav;base64," + wav.toString("base64");
  let status = null;
  const started = performance.now();
  const text = await localServices.transcribe(
    dataUrl,
    async (url, init) => {
      const res = await fetch(url, init);
      status = res.status;
      return res;
    },
    new AbortController().signal,
    "zh",
  );
  const ms = elapsed(started);
  if (status !== 200) throw Error("inference returned HTTP " + status);
  if (typeof text !== "string") throw Error("transcript is not a string");
  return {
    ms,
    detail: `health=ok, HTTP ${status}, text=${JSON.stringify(text)}`,
  };
}

async function fastPathCheck() {
  const cases = [
    ["打开计算器", (s) => s?.action === "open" && s.text === "calculator"],
    [
      "请帮我向下滚动一下",
      (s) => s?.action === "scroll" && Number.isFinite(s.dy) && s.dy > 0,
    ],
    ["截图", (s) => s?.action === "copy_region"],
  ];
  const results = [];
  const started = performance.now();
  for (const [input, ok] of cases) {
    const t0 = performance.now();
    const step = commands.local(input, "zh", process.platform);
    if (!step) throw Error("no local match for " + input);
    commands.validate([step]);
    if (!ok(step))
      throw Error(
        "unexpected action for " + input + ": " + JSON.stringify(step),
      );
    results.push(`${input} -> ${JSON.stringify(step)} (${elapsed(t0)}ms)`);
  }
  const ms = elapsed(started);
  return { ms, detail: results.join("; ") };
}

async function ttsCheck() {
  const cli = ttsConfig.readBailianCli();
  if (!cli?.apiKey) throw Error("Bailian CLI config has no API key");
  const config = ttsConfig.resolveTtsConfig({}, process.env);
  const apiKey = ttsConfig.readTtsKey({}, null, process.env);
  if (!apiKey) throw Error("No Bailian TTS API key available");
  const endpoint = ttsConfig.ttsEndpoint(config);

  let firstChunkAt = null;
  let chunks = 0;
  let bytes = 0;
  let startedAt = 0;
  let settle;
  const finished = new Promise((resolve, reject) => {
    settle = { resolve, reject };
  });
  const tts = new BailianTts({
    apiKey,
    config,
    onAudio: (buf) => {
      if (firstChunkAt === null) firstChunkAt = performance.now();
      chunks++;
      bytes += buf.length;
    },
    onDone: () => settle.resolve(),
    onError: (err) => settle.reject(err),
  });

  const timeout = setTimeout(
    () => settle.reject(Error("TTS timed out after 30s")),
    30000,
  );
  try {
    startedAt = performance.now();
    const ok = await tts.start();
    if (!ok) throw Error("TTS start failed");
    tts.text("端到端闭环验证通过。");
    tts.end();
    await finished;
  } finally {
    clearTimeout(timeout);
    tts.close();
  }
  const totalMs = elapsed(startedAt);
  const ttfbMs =
    firstChunkAt === null ? null : Math.round(firstChunkAt - startedAt);
  if (!(chunks > 0)) throw Error("received no PCM audio chunks");
  if (!(bytes > 10000)) throw Error("PCM bytes " + bytes + " <= 10000");
  return {
    ms: totalMs,
    detail: `model=${config.model}, voice=${config.voice}, endpoint=${endpoint}, chunks=${chunks}, bytes=${bytes}, TTFB=${ttfbMs}ms, total=${totalMs}ms`,
  };
}

async function vlmCheck(opts) {
  const env = process.env;
  const cli = ttsConfig.readBailianCli();
  const defaults = providers.applyBailianDefaults({}, env, cli);
  const baseUrl =
    opts.baseUrl || env.OPENSKY_E2E_BASE_URL || defaults.customBaseUrl;
  const model = opts.model || env.OPENSKY_E2E_MODEL || defaults.models?.custom;
  if (!baseUrl) throw Error("applyBailianDefaults produced no customBaseUrl");
  if (!model) throw Error("applyBailianDefaults produced no models.custom");

  const storage = {
    decryptString: () => {
      throw Error("No saved custom secret");
    },
  };
  const apiKey =
    env.DASHSCOPE_API_KEY ||
    env.OPENSKY_CUSTOM_API_KEY ||
    providers.readKey("custom", defaults, storage, env) ||
    cli?.apiKey;
  if (!apiKey) throw Error("No Bailian VLM API key available");

  const jpeg = Buffer.from(MINIMAL_JPEG_BASE64, "base64");
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8)
    throw Error("test JPEG has invalid SOI marker");
  if (jpeg[jpeg.length - 2] !== 0xff || jpeg[jpeg.length - 1] !== 0xd9)
    throw Error("test JPEG has invalid EOI marker");
  const imageUrl = "data:image/jpeg;base64," + MINIMAL_JPEG_BASE64;

  const endpoint = normalizeBaseUrl(baseUrl) + "/chat/completions";
  const body = {
    model,
    messages: [
      { role: "system", content: instructions },
      {
        role: "user",
        content: [
          { type: "text", text: "请用一句话描述这张图片。" },
          { type: "image_url", image_url: { url: imageUrl } },
        ],
      },
    ],
    tools: [
      {
        type: "function",
        function: {
          name: commands.tool.name,
          description: commands.tool.description,
          parameters: commands.tool.parameters,
        },
      },
    ],
  };

  const started = performance.now();
  const res = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(90000),
    headers: {
      Authorization: "Bearer " + apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const ms = elapsed(started);
  if (res.status !== 200) {
    let detail = "";
    try {
      const err = await res.json();
      const msg =
        err?.error?.message ??
        (typeof err?.error === "string" ? err.error : "");
      if (msg) detail = ": " + String(msg).slice(0, 160);
    } catch {}
    throw Error(`HTTP ${res.status}${detail}`);
  }
  const data = await res.json();
  const message = data?.choices?.[0]?.message;
  if (!message) throw Error("response has no choices[0].message");

  let summary;
  const text =
    typeof message.content === "string" ? message.content.trim() : "";
  if (text) {
    summary = "text=" + JSON.stringify(text.slice(0, 120));
  } else if (Array.isArray(message.tool_calls) && message.tool_calls.length) {
    if (message.tool_calls.length !== 1)
      throw Error("expected exactly one tool_call");
    const call = message.tool_calls[0];
    if (call?.function?.name !== commands.tool.name)
      throw Error(
        "unexpected tool name " + JSON.stringify(call?.function?.name),
      );
    let parsed;
    try {
      parsed = JSON.parse(call.function.arguments);
    } catch {
      throw Error("tool_call arguments are not valid JSON");
    }
    commands.validate(parsed?.steps);
    summary = "tool_call=" + JSON.stringify(parsed.steps);
  } else {
    throw Error("neither text nor desktop tool_call returned");
  }
  return {
    ms,
    detail: `model=${model}, endpoint=${endpoint}, HTTP 200, ${summary}`,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const checks = [
    ["1. 本地 Whisper STT 闭环", whisperCheck],
    ["2. 本地中文零 Token 快路径", fastPathCheck],
    ["3. 百炼 CosyVoice TTS 流式闭环", ttsCheck],
    ["4. 百炼 VLM 视觉大脑闭环", () => vlmCheck(opts)],
  ];
  const rows = [];
  for (const [name, fn] of checks) {
    try {
      const { ms, detail } = await fn();
      rows.push({ name, pass: true, ms, detail });
      console.log(`PASS ${name} (${ms}ms): ${detail}`);
    } catch (err) {
      const message = err?.message || String(err);
      rows.push({ name, pass: false, ms: "-", detail: message });
      console.log(`FAIL ${name}: ${message}`);
    }
    await sleep(50);
  }

  console.log("\n===== E2E SUMMARY =====");
  const width = Math.max(...rows.map((r) => [...r.name].length), 8);
  const pad = (s, n) => s + " ".repeat(Math.max(0, n - [...s].length));
  console.log(`${pad("项目", width)} | 结果 | 耗时     | 详情`);
  console.log("-".repeat(width + 60));
  for (const row of rows) {
    const ms = row.ms === "-" ? "-" : row.ms + "ms";
    console.log(
      `${pad(row.name, width)} | ${row.pass ? "PASS" : "FAIL"} | ${pad(ms, 8)} | ${row.detail}`,
    );
  }
  const failed = rows.filter((r) => !r.pass).length;
  console.log(
    `\n总计: ${rows.length - failed}/${rows.length} 通过, ${failed} 失败`,
  );
  if (failed) process.exitCode = 1;
}

main().catch((err) => {
  console.error("Fatal: " + (err?.message || String(err)));
  process.exitCode = 1;
});
