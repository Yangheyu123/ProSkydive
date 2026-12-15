const $ = (id) => document.getElementById(id);
const input = $("prompt");
const defaultPrompt = input.placeholder;
let wording;
function applyLanguage(settings) {
  const entry = settings.languages.find((l) => l.id === settings.language);
  wording = entry?.status;
  input.lang = $("answer").lang = entry?.id || "";
  input.placeholder =
    entry?.examples && entry.id !== "en"
      ? "“" + entry.examples[0] + "”"
      : defaultPrompt;
  refresh();
}
let voice = false,
  busy = false,
  stream,
  context,
  recorder,
  display,
  opening,
  version = 0;
const video = document.createElement("video");
video.muted = true;
new ResizeObserver(() =>
  sky.send("resize", document.querySelector("main").offsetHeight + 32),
).observe(document.querySelector("main"));
function refresh() {
  const text = !!input.value.trim();
  $("go").classList.toggle("text", text);
  $("go").classList.toggle("voice", voice);
  $("go").title = text ? "Run command" : voice ? "End voice" : "Start voice";
  $("go").setAttribute("aria-label", $("go").title);
  $("stop").hidden = !busy && !voice;
  $("state").textContent = voice
    ? prefs?.liveModels?.[prefs.provider] || prefs?.provider === "minicpm"
      ? "Sharing mic + screen"
      : wording?.listening || "Listening"
    : busy
      ? wording?.working || "Working"
      : "";
  $("identity").classList.toggle("listening", voice);
}
function status(text) {
  $("response").hidden = !text;
  $("answer").textContent =
    wording && text === "Listening…"
      ? wording.listening + "…"
      : wording && text === "Done"
        ? wording.done
        : text;
  $("answer").scrollTop = $("answer").scrollHeight;
}
function fail(e) {
  status(
    e.message.replace(/^Error invoking remote method '[^']+': Error: /, ""),
  );
}
input.oninput = () => {
  refresh();
  if (input.value.length === 1 && $("settings").hidden) sky.send("warm");
};
$("dismiss").onclick = () => status("");
function release() {
  version++;
  if (recorder?.state === "recording") recorder.stop();
  display?.getTracks().forEach((t) => t.stop());
  display = null;
  video.srcObject = null;
  frameCanvas.width = 0;
  cachedFrame = null;
  cachedThumb = null;
  cachedFrameSize = "";
  opening = null;
}
let speakerContext = null,
  speakerNode = null,
  speakerReady = null,
  ttsPlaying = false,
  ttsTurn = 0;
async function loadWorklet(ctx, file) {
  const url = new URL(file, location.href).href;
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await ctx.audioWorklet.addModule(url);
      return;
    } catch (err) {
      lastError = err;
      if (ctx.state === "closed" || attempt === 2) throw err;
      await new Promise((r) => setTimeout(r, 80 * (attempt + 1)));
    }
  }
  throw lastError;
}
async function ensureSpeaker(sampleRate = 24000) {
  if (speakerNode && speakerContext && speakerContext.state !== "closed") {
    await speakerContext.resume();
    return speakerNode;
  }
  if (speakerReady) return speakerReady;
  speakerReady = (async () => {
    speakerContext = new AudioContext({ sampleRate });
    await loadWorklet(speakerContext, "playback.js");
    speakerNode = new AudioWorkletNode(speakerContext, "tts-player", {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    speakerNode.port.onmessage = (e) => {
      if (e.data?.type === "drained") {
        ttsPlaying = false;
        if (ttsTurn) sky.send("ttsEnded", ttsTurn);
      }
    };
    speakerNode.connect(speakerContext.destination);
    await speakerContext.resume();
    return speakerNode;
  })().finally(() => {
    speakerReady = null;
  });
  return speakerReady;
}
function stopSpeaker() {
  ttsPlaying = false;
  ttsTurn = 0;
  speakerNode?.port.postMessage({ type: "stop" });
}
function reset() {
  release();
  stopSpeaker();
  context?.close();
  context = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  voice = busy = false;
  refresh();
}
async function startVoice(automatic) {
  const v = version;
  const session = await sky.invoke("voice", automatic);
  if (v !== version || !session) return;
  voice = true;
  refresh();
  const mic = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  if (v !== version) {
    mic.getTracks().forEach((t) => t.stop());
    return;
  }
  stream = mic;
  stream.getAudioTracks()[0].onended = () => {
    if (stream === mic) sky.send("stop");
  };
  context = new AudioContext({ sampleRate: session.rate || 24000 });
  await loadWorklet(context, "audio.js");
  if (v !== version) return;
  const processor = new AudioWorkletNode(context, "pcm");
  processor.port.onmessage = (e) => {
    if (voice && !ttsPlaying) sky.send("audio", e.data);
  };
  context
    .createMediaStreamSource(stream)
    .connect(processor)
    .connect(context.destination);
  await context.resume();
  if (v === version && session.capture) await capture();
}
$("command").onsubmit = async (e) => {
  e.preventDefault();
  if (!$("settings").hidden) return;
  if (input.value.trim()) {
    sky.send("command", input.value);
    input.value = "";
    refresh();
  } else if (voice) sky.send("stop");
  else await beginVoice();
};
async function beginVoice(automatic = false) {
  try {
    if (!prefs?.onboarded) {
      await openSettings();
      return;
    }
    await startVoice(automatic);
  } catch (e) {
    sky.send("stop");
    setTimeout(() => fail(e), 60);
  }
}
$("stop").onclick = () => sky.send("stop");
document.onkeydown = (e) => {
  if (e.isComposing) return;
  if (e.key === "Escape") {
    if (!$("settings").hidden) $("back").click();
    else sky.send("hide");
  }
};
function capture() {
  if (opening) return opening;
  const v = version;
  opening = (async () => {
    const s = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 24 },
      audio: false,
    });
    if (v !== version) {
      s.getTracks().forEach((t) => t.stop());
      throw Error("Cancelled");
    }
    display = s;
    s.getVideoTracks()[0].onended = () => sky.send("stop");
    video.srcObject = s;
    await video.play();
  })();
  return opening;
}
const frameCanvas = document.createElement("canvas");
function frameEnv(name) {
  const value = Number(globalThis.process?.env?.[name]);
  return Number.isFinite(value) && value > 0 ? value : 0;
}
const frameMaxDim = Math.round(frameEnv("OPENSKY_FRAME_MAX_DIM")) || 1440;
const rawFrameQuality = frameEnv("OPENSKY_FRAME_QUALITY");
const frameQuality = rawFrameQuality
  ? Math.min(1, rawFrameQuality > 1 ? rawFrameQuality / 100 : rawFrameQuality)
  : 0.76;
const thumbCanvas = document.createElement("canvas");
thumbCanvas.width = 32;
thumbCanvas.height = 18;
const thumbContext = thumbCanvas.getContext("2d", {
  willReadFrequently: true,
});
const thumbThreshold = 0.4;
let cachedFrame = null,
  cachedThumb = null,
  cachedFrameSize = "";
function frameChanged(canvas, width, height) {
  thumbContext.drawImage(canvas, 0, 0, 32, 18);
  const current = thumbContext.getImageData(0, 0, 32, 18).data;
  const size = width + "x" + height;
  if (!cachedThumb || size !== cachedFrameSize) {
    return { changed: true, current, size, mean: Infinity };
  }
  let difference = 0;
  for (let i = 0; i < current.length; i += 4) {
    difference += Math.abs(current[i] - cachedThumb[i]);
    difference += Math.abs(current[i + 1] - cachedThumb[i + 1]);
    difference += Math.abs(current[i + 2] - cachedThumb[i + 2]);
  }
  const mean = difference / (32 * 18 * 3);
  return { changed: mean >= thumbThreshold, current, size, mean };
}
async function media(kind, arg, options) {
  await capture();
  if (kind === "record") {
    const parts = [];
    const blob = await new Promise((resolve, reject) => {
      recorder = new MediaRecorder(display, { mimeType: "video/webm" });
      const current = recorder;
      current.ondataavailable = (e) => parts.push(e.data);
      current.onerror = () => reject(Error("Recording failed"));
      current.onstop = () => resolve(new Blob(parts));
      current.start();
      setTimeout(() => {
        if (current.state === "recording") current.stop();
      }, arg * 1000);
    });
    return blob.arrayBuffer();
  }
  const { videoWidth: w, videoHeight: h } = video;
  const c = kind === "crop" ? document.createElement("canvas") : frameCanvas;
  const r = kind === "crop" ? arg : { x: 0, y: 0, w: 1000, h: 1000 };
  const scale = kind === "crop" ? 1 : Math.min(1, frameMaxDim / Math.max(w, h));
  const width = Math.max(1, Math.round(((w * r.w) / 1000) * scale));
  const height = Math.max(1, Math.round(((h * r.h) / 1000) * scale));
  if (c.width !== width) c.width = width;
  if (c.height !== height) c.height = height;
  c.getContext("2d").drawImage(
    video,
    (w * r.x) / 1000,
    (h * r.y) / 1000,
    (w * r.w) / 1000,
    (h * r.h) / 1000,
    0,
    0,
    c.width,
    c.height,
  );
  if (kind === "crop") return c.toDataURL();
  const frame = frameChanged(c, width, height);
  const dedupe =
    options === true ||
    arg === true ||
    options?.dedupe === true ||
    (arg && typeof arg === "object" && arg.dedupe === true);
  if (dedupe && !frame.changed && cachedFrame) return cachedFrame;
  const data = c.toDataURL("image/jpeg", frameQuality);
  cachedFrame = data;
  cachedThumb = frame.current;
  cachedFrameSize = frame.size;
  return data;
}
sky.on("ui", async (name, data) => {
  if (name === "updateProgress") {
    $("checkUpdates").disabled = !!data;
    $("updateStatus").textContent = data || "Updates from GitHub";
    return;
  }
  switch (name) {
    case "tts": {
      const { phase, turn, chunk, sampleRate } = data || {};
      if (phase === "start") {
        ttsTurn = turn;
        ttsPlaying = true;
        ensureSpeaker(sampleRate || 24000)
          .then((node) => node.port.postMessage({ type: "stop" }))
          .catch(() => {
            ttsPlaying = false;
          });
      } else if (phase === "audio") {
        if (turn !== ttsTurn || !chunk) break;
        ensureSpeaker(sampleRate || 24000)
          .then((node) => {
            if (turn === ttsTurn)
              node.port.postMessage({ type: "audio", chunk });
          })
          .catch(() => {});
      } else if (phase === "end") {
        if (turn !== ttsTurn) break;
        speakerNode?.port.postMessage({ type: "end" });
      } else if (phase === "stop") {
        if (!turn || turn === ttsTurn) stopSpeaker();
      }
      break;
    }
    case "setup":
      input.value = data;
      refresh();
      if ($("settings").hidden) $("gear").click();
      break;
    case "reconnect":
      if ($("settings").hidden) openSettings(null, true);
      break;
    case "model":
      displayModel(prefs.provider, data);
      break;
    case "focus":
      input.focus();
      break;
    case "status":
      status(data);
      break;
    case "busy":
      busy = data;
      refresh();
      break;
    case "reset":
      reset();
      break;
    case "release":
      release();
      break;
    case "cancel":
      if (recorder?.state === "recording") recorder.stop();
      break;
    case "media":
      try {
        sky.send(
          "result",
          data.id,
          await media(data.kind, data.arg, { dedupe: data.dedupe === true }),
        );
      } catch (e) {
        sky.send("result", data.id, null, e.message);
      }
  }
});
input.focus();
