const DEFAULT_MODEL = "qwen3-asr-flash";
const DEFAULT_TIMEOUT_MS = 20000;
const ASR_PATH = "/api/v1/services/aigc/multimodal-generation/generation";
const defaultOrigin = "https://dashscope.aliyuncs.com";
const intlOrigin = "https://dashscope-intl.aliyuncs.com";

function isBailianAsrUrl(value) {
  try {
    const host = new URL(value).hostname.toLowerCase();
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

function asrEndpoint({ endpoint, baseUrl, region } = {}) {
  const explicit = typeof endpoint === "string" ? endpoint.trim() : "";
  if (explicit) {
    const url = URL.parse(explicit);
    if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password)
      throw Error("Invalid Bailian speech recognition endpoint.");
    return url.href;
  }
  if (typeof baseUrl === "string" && baseUrl.trim()) {
    const base = URL.parse(baseUrl.trim());
    if (
      base &&
      /^https?:$/.test(base.protocol) &&
      !base.username &&
      !base.password
    )
      return base.origin + ASR_PATH;
  }
  return (region === "ap-southeast-1" ? intlOrigin : defaultOrigin) + ASR_PATH;
}

function asrLanguage(language) {
  if (typeof language !== "string") return "";
  const id = language.trim().toLowerCase().split("-")[0];
  if (id === "auto" || !/^[a-z]{2,3}$/.test(id)) return "";
  return id;
}

function audioBody(audioDataUrl) {
  if (typeof audioDataUrl !== "string")
    throw Error("Missing audio for Bailian speech recognition.");
  const match =
    /^data:audio\/(?:wav|wave|x-wav)(?:;[^,]*)?;base64,([A-Za-z0-9+/=\s]+)$/i.exec(
      audioDataUrl.trim(),
    );
  if (!match) {
    throw Error("Bailian speech recognition needs a base64 WAV recording.");
  }
  const bytes = Buffer.from(match[1], "base64");
  if (!bytes.length)
    throw Error("Bailian speech recognition needs a base64 WAV recording.");
  return {
    dataUrl: "data:audio/wav;base64," + bytes.toString("base64"),
    bytes: bytes.length,
  };
}

function responseText(data) {
  const message =
    data?.output?.choices?.[0]?.message ?? data?.choices?.[0]?.message;
  const content = message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const text = content
      .map((part) =>
        typeof part === "string"
          ? part
          : typeof part?.text === "string"
            ? part.text
            : "",
      )
      .join("");
    return text.trim() ? text : undefined;
  }
  if (typeof data?.output?.text === "string") return data.output.text;
  return undefined;
}

function errorDetail(body, apiKey) {
  try {
    const message =
      body?.message ??
      body?.error?.message ??
      (typeof body?.error === "string" ? body.error : undefined);
    if (typeof message !== "string") return "";
    let detail = message.replace(/\s+/g, " ").trim().slice(0, 160);
    if (apiKey) detail = detail.split(apiKey).join("[redacted]");
    return detail;
  } catch {
    return "";
  }
}

async function transcribeBailian(audioDataUrl, options = {}) {
  const apiKey =
    typeof options.apiKey === "string" ? options.apiKey.trim() : "";
  if (!apiKey)
    throw Error("Add a Bailian API key for speech recognition in Settings.");
  const { dataUrl } = audioBody(audioDataUrl);
  const endpoint = asrEndpoint(options);
  const model = options.model || DEFAULT_MODEL;
  const language = asrLanguage(options.language);
  const timeoutMs =
    Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS;
  const request = options.request || fetch;
  const signal = options.signal;
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const payload = {
    model,
    input: {
      messages: [{ role: "user", content: [{ audio: dataUrl }] }],
    },
    parameters: {
      asr_options: {
        enable_itn: false,
        ...(language ? { language } : {}),
      },
    },
  };
  let res;
  try {
    res = await request(endpoint, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: "Bearer " + apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: combined,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    if (timeout.aborted) throw Error("Bailian speech recognition timed out.");
    throw Error("Could not reach Bailian speech recognition.");
  }
  if (!res.ok) {
    let body = null;
    try {
      body = await res.json();
    } catch {}
    if (res.status === 401 || res.status === 403)
      throw Error("Check your Bailian API key for speech recognition.");
    if (res.status === 402)
      throw Error("Bailian account needs more credits for speech recognition.");
    if (res.status === 429)
      throw Error(
        "Bailian speech recognition rate limit reached. Try again shortly.",
      );
    const detail = errorDetail(body, apiKey);
    throw Error(
      "Bailian speech recognition returned " +
        res.status +
        (detail ? ": " + detail : "."),
    );
  }
  let data;
  try {
    data = await res.json();
  } catch {
    throw Error("Bailian speech recognition returned invalid JSON.");
  }
  if (signal?.aborted) {
    const aborted = Error("The operation was aborted.");
    aborted.name = "AbortError";
    throw aborted;
  }
  const raw = responseText(data);
  if (typeof raw !== "string")
    throw Error("Bailian speech recognition returned no transcript.");
  return raw
    .trim()
    .replace(/[.!?。！？]+$/u, "")
    .trim();
}

module.exports = {
  DEFAULT_MODEL,
  isBailianAsrUrl,
  asrEndpoint,
  transcribeBailian,
};
