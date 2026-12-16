const WebSocket = require("ws");
const { isDeepStrictEqual } = require("node:util");
const { setTimeout: delay } = require("node:timers/promises");
const { validate, local } = require("./commands");
const { readLabel } = require("./pointing");
const { isLoud } = require("./speech");
const { google, router } = require("./gemini-wire");
const { liveModels } = require("./providers");
const { resolveProxyAgent } = require("./proxy-agent");
const { NetworkGuard, classifyFailure } = require("./network-guard");
const {
  isActionRequest,
  isMultiStepRequest,
  isSingleStepAction,
} = require("./action-intent");

const jpeg = "data:image/jpeg;base64,";
const frameInterval = 1000;
const observeWait = 400;

function frameHash(frame) {
  let hash = 2166136261;
  for (let i = 0; i < frame.length; i++) {
    hash ^= frame.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16) + ":" + frame.length;
}

function waitForObservation(observe) {
  if (typeof observe !== "function") return Promise.resolve("");
  let observed;
  try {
    observed = Promise.resolve(observe());
  } catch {
    return Promise.resolve("");
  }
  const value = observed
    .then((context) => (typeof context === "string" ? context : ""))
    .catch(() => "");
  return new Promise((resolve) => {
    let settled = false;
    const finish = (context) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(context);
    };
    const timer = setTimeout(() => finish(""), observeWait);
    timer.unref?.();
    value.then(finish);
  });
}

// Utterances that describe operating the computer. Only a turn whose request
// matches here can trigger a continuation nudge; pure conversation never does.
const zhAction =
  /打开网页|打开|点开|点击|单击|双击|右键|搜索|搜一下|查找|查询|查一下|输入|填写|关闭|滚动|发送|回复|前往|跳转|访问|导航|启动|退出|聚焦|切换|勾选|选中|保存|下载|删除|复制|粘贴|刷新|最小化|最大化|播放|暂停|登录|订阅|写|按(?!钮)|拖/gu;
const enAction =
  /\b(?:open|launch|start|click|tap|select|check|search|type|enter|close|scroll|navigate|visit|go to|browse|write|send|submit|press|play|pause|download|save|delete|copy|paste|refresh|minimize|maximize|focus|switch|log in|login)\b/gi;
const connectors =
  /然后|接着|并且|再|最后|之后|随后|\b(?:and then|then|after that|afterwards)\b/i;
// "the send button" names a control, it is not a second step.
const enModifier =
  /\b(?:send|save|search|share|login|log in|download|delete|close|open|play|pause|enter|submit|refresh|copy|paste|write|start|stop|check|switch|focus|minimize|maximize)(?=\s+(?:button|box|bar|menu|icon|link|tab|field|window|key|list|page)\b)/gi;

// An action request is multi-step when it chains clauses or names two or
// more distinct actions, e.g. "打开浏览器，搜索 xxx，然后点开第一个结果".
function detectGoal(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(enModifier, "control");
  const found = [
    ...[...cleaned.matchAll(zhAction)].map((m) => ({
      verb: m[0],
      start: m.index,
      end: m.index + m[0].length,
    })),
    ...[...cleaned.matchAll(enAction)].map((m) => ({
      verb: m[0],
      start: m.index,
      end: m.index + m[0].length,
    })),
  ].sort((a, b) => a.start - b.start || b.end - a.end);
  const steps = [];
  let last = null;
  for (const match of found) {
    // A verb glued to the previous one ("点击发送按钮") names the target,
    // not a second step.
    if (!(last && match.start <= last.end)) steps.push(match);
    last = match;
  }
  if (!steps.length) return null;
  const verbs = new Set(steps.map((step) => step.verb.toLowerCase()));
  return {
    goal: trimmed,
    isAction: true,
    isMultiStep:
      verbs.size > 1 ||
      // A connector chains steps only alongside a second action token, so a
      // single action with an adverb ("把浏览器再打开一次") stays one step.
      (connectors.test(cleaned) && steps.length > 1),
  };
}

// Never keep nudging past these budgets, or a confused model loops forever.
const maxNudges = 2;
const maxToolRounds = 12;
const completion = /已(经)?完成|全部完成|完成目标|completed|all done/i;

function applyGoal(turn, raw) {
  const goal = detectGoal(raw);
  const action = !!goal?.isAction || isActionRequest(raw);
  const multiStep = !!goal?.isMultiStep || isMultiStepRequest(raw);
  turn.action = action;
  turn.isAction = action;
  turn.multiStep = multiStep;
  turn.isMultiStep = multiStep;
  if (action) turn.goal = goal?.goal || String(raw || "").trim();
}

// One capture at a time. Skip unchanged background frames.
// A tool result must never be paired with a frame taken before the action.
class ScreenStream {
  constructor(frame, send, error) {
    this.frame = frame;
    this.send = send;
    this.error = error;
    this.lastSent = -Infinity;
    this.lastHash = null;
    this.controller = new AbortController();
  }
  pause() {
    this.continuous = false;
    clearTimeout(this.timer);
    this.timer = null;
  }
  close() {
    this.pause();
    this.controller.abort();
    this.previous = null;
    this.lastHash = null;
  }
  async update(inline = false, immediate = false) {
    const { signal } = this.controller;
    while (this.reading) await this.reading;
    if (signal.aborted) return;
    clearTimeout(this.timer);
    this.reading = this.capture(signal, inline, immediate);
    try {
      return await this.reading;
    } finally {
      this.reading = null;
      if (!signal.aborted && this.continuous)
        this.timer = setTimeout(
          () => this.update().catch(this.error),
          frameInterval,
        );
    }
  }
  async capture(signal, inline, immediate) {
    let frame = await this.frame(this.continuous);
    // Gemini's ordered content and tool responses accept an inline image.
    // This keeps a new observation tied to the exact request that needs it.
    if (inline && !signal.aborted) {
      if (!frame?.startsWith(jpeg))
        throw Error("Missing Gemini Live screen frame.");
      this.previous = frame;
      this.lastHash = frameHash(frame);
      return frame.slice(jpeg.length);
    }
    if (signal.aborted || !frame || this.previous === frame) return;
    let hash = frameHash(frame);
    if (this.lastHash === hash) return;
    if (!immediate && !this.continuous) return;
    if (!immediate) {
      const wait = this.lastSent + frameInterval - performance.now();
      if (wait > 0) {
        // A just-completed action may still have the same view. In that case
        // we already returned above, without holding up the tool response.
        await delay(Math.ceil(wait), null, { signal }).catch(() => {});
        if (signal.aborted) return;
        frame = await this.frame(this.continuous);
      }
    }
    if (signal.aborted || !frame || this.previous === frame) return;
    hash = frameHash(frame);
    if (this.lastHash === hash) return;
    if (!immediate && !this.continuous) return;
    if (!frame.startsWith(jpeg))
      throw Error("Gemini Live needs a JPEG screen frame.");
    this.send(frame.slice(jpeg.length));
    this.lastSent = performance.now();
    this.previous = frame;
    this.lastHash = hash;
  }
}

class Gemini {
  constructor(key, callbacks, Socket = WebSocket) {
    Object.assign(this, callbacks);
    this.Socket = Socket;
    this.observe = callbacks.observe;
    this.direct = this.provider === "gemini";
    if (!liveModels[this.provider]?.includes(this.model))
      throw Error("Choose a Gemini Live model in Settings.");
    if (
      !key ||
      (!this.direct && !key.startsWith("sk-or-")) ||
      (this.direct && key.startsWith("sk-"))
    )
      throw Error(
        this.direct
          ? "Add a Google Gemini API key in Settings."
          : "Add an OpenRouter API key in Settings.",
      );
    this.wire = (this.direct ? google : router)(
      key,
      this.model,
      this.preferences,
    );
    this.rate = this.wire.rate;
    this.seen = new Set();
    this.guard =
      callbacks.networkGuard ||
      (typeof callbacks.resolveProxy === "function"
        ? new NetworkGuard()
        : null);
    this.candidate = null;
    this.heartbeat = null;
    this.pingPending = false;
    this.reconnecting = false;
  }
  async voiceReady() {
    await this.connect();
  }
  connect() {
    if (this.closed) return Promise.resolve();
    return (this.connection ??= this.open());
  }
  async open(retry = true) {
    if (this.guard) return this.openGuarded(retry);
    const { url, headers } = this.wire;
    const agent =
      this.Socket === WebSocket
        ? await resolveProxyAgent(url, this.resolveProxy)
        : undefined;
    if (this.closed) return;
    return new Promise((resolve, reject) => {
      const ws = (this.ws = new this.Socket(url, {
        headers,
        ...(agent ? { agent } : {}),
        perMessageDeflate: false,
        handshakeTimeout: 10000,
      }));
      const current = () => !this.closed && ws === this.ws;
      const fail = (message) => {
        if (!current()) return;
        if (this.ready) this.fail(message);
        else {
          reject(Error(message));
          this.disconnect();
        }
      };
      const setup = () => this.send(this.wire.setup(this.handle));
      this.finishConnect = resolve;
      this.timeout = setTimeout(
        () => fail("Gemini Live connection timed out."),
        15000,
      );
      ws.on("open", () => {
        if (current() && this.direct) setup();
      });
      ws.on("error", () =>
        fail("Gemini Live connection failed. Check your network and API key."),
      );
      ws.on("unexpected-response", (_, res) => {
        res.resume();
        if (!current()) return;
        if (retry && res.statusCode === 503) {
          // No session was established, so no input or action is replayed.
          this.finishConnect = null;
          this.disconnect();
          const retrying = delay(400).then(() =>
            this.closed || this.connection !== retrying
              ? undefined
              : this.open(false),
          );
          this.connection = retrying;
          resolve(retrying);
          return;
        }
        fail(
          {
            401: "Check your Gemini Live provider key.",
            402: "OpenRouter needs more credits.",
            403: "Check your API key and access to this Live model.",
            429: "Gemini Live rate limit reached. Try again shortly.",
            503: "Gemini Live is temporarily unavailable. Try again shortly.",
          }[res.statusCode] ||
            "Gemini Live refused the connection (" + res.statusCode + ").",
        );
      });
      ws.on("close", (code) =>
        fail(
          code === 1008 || code === 1007
            ? "Check your API key and access to " + this.model + "."
            : "Gemini Live disconnected. Start again to reconnect.",
        ),
      );
      ws.on("message", (data) => {
        if (!current()) return;
        let event;
        try {
          event = this.wire.read(JSON.parse(data));
        } catch {
          return fail("Invalid Gemini Live message.");
        }
        if (event.error)
          return fail(
            "Gemini Live request failed. Check model access and quota.",
          );
        if (event.setup) return setup();
        if (event.ready && !this.ready) {
          clearTimeout(this.timeout);
          this.ready = true;
          this.finishConnect = null;
          this.screen = new ScreenStream(
            this.frame,
            (data) => this.send(this.wire.image(data)),
            (e) => fail(e.message),
          );
          if (this.streaming) this.startVideo();
          resolve();
          return;
        }
        if (this.ready) this.receive(event).catch((e) => fail(e.message));
      });
    });
  }
  async openGuarded(retry = true) {
    const maxAttempts = retry ? 5 : 1;
    const excluded = [];
    let lastVerdict = null;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (this.closed) return;
      let picked;
      try {
        const options = {
          resolveProxy: this.resolveProxy,
          excludeIds: excluded,
          probeLocalPorts: attempt > 0,
        };
        picked = await this.guard.pickProxyAgent(this.wire.url, options);
        if (picked.candidate?.type === "direct") {
          picked = await this.guard.pickProxyAgent(this.wire.url, {
            ...options,
            probeLocalPorts: true,
          });
        }
      } catch (error) {
        lastVerdict = classifyFailure(null, "", error);
        break;
      }
      if (this.closed) return;
      const { agent, candidate } = picked;
      const result = await this.trySocket(agent, candidate);
      if (this.closed) return;
      if (result.ok) {
        this.guard.markSuccess(candidate);
        this.candidate = candidate;
        return;
      }
      if (result.closed) return;
      lastVerdict = result.verdict;
      excluded.push(candidate.id);
      const kind = result.verdict.kind;
      if (kind === "auth" || kind === "quota" || kind === "api") {
        this.guard.markFailure(candidate, kind);
        this.disconnect();
        throw Error(result.verdict.message);
      }
      if (kind === "region") this.guard.markFailure(candidate, "region");
      else this.guard.markFailure(candidate, "transient");
      if (attempt + 1 < maxAttempts) {
        this.status?.(
          kind === "region"
            ? "代理出口受限，正在自动切换备用网络通道…"
            : "网络连接异常，正在自动切换备用网络通道…",
        );
        await delay(attempt === 0 ? 100 : 300);
      }
    }
    const verdict =
      lastVerdict ||
      classifyFailure(null, "", Error("No available network channel."));
    const message =
      excluded.length > 1
        ? `${verdict.message}（已自动切换尝试 ${excluded.length} 个通道）`
        : verdict.message;
    this.disconnect();
    throw Error(message);
  }
  trySocket(agent, candidate) {
    return new Promise((resolve) => {
      if (this.closed) {
        resolve({ ok: false, closed: true });
        return;
      }
      const { url, headers } = this.wire;
      const ws = (this.ws = new this.Socket(url, {
        headers,
        ...(agent ? { agent } : {}),
        perMessageDeflate: false,
        handshakeTimeout: 10000,
      }));
      let settled = false;
      let established = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        if (this.ws === ws) this.ws = null;
        try {
          if (typeof ws.terminate === "function") ws.terminate();
          else ws.close();
        } catch {}
        resolve({
          ok: false,
          verdict: classifyFailure(
            null,
            "",
            Object.assign(Error("connection timed out"), { code: "ETIMEDOUT" }),
          ),
        });
      }, 15000);
      if (timer.unref) timer.unref();
      const rejectAttempt = (verdict) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.ws === ws) this.ws = null;
        try {
          if (typeof ws.terminate === "function") ws.terminate();
          else ws.close();
        } catch {}
        resolve({ ok: false, verdict });
      };
      const runtimeFail = (message) => {
        if (this.closed || ws !== this.ws) return;
        this.fail(message);
      };
      ws.on("open", () => {
        if (ws === this.ws && !this.closed && this.direct) {
          this.send(this.wire.setup(this.handle));
        }
      });
      ws.on("error", (err) => {
        if (!established) rejectAttempt(classifyFailure(null, "", err));
      });
      ws.on("unexpected-response", (_, res) => {
        if (settled) {
          res.resume?.();
          return;
        }
        const chunks = [];
        let size = 0;
        res.on("data", (chunk) => {
          if (size < 65536) chunks.push(Buffer.from(chunk));
          size += chunk.length;
        });
        let completed = false;
        const verify = () => {
          if (completed) return;
          completed = true;
          rejectAttempt(
            classifyFailure(
              res.statusCode,
              Buffer.concat(chunks).toString("utf8"),
            ),
          );
        };
        res.once("end", verify);
        res.once("close", verify);
        res.once("error", verify);
      });
      ws.on("pong", () => {
        if (ws === this.ws) this.pingPending = false;
      });
      ws.on("close", (code) => {
        if (!established) {
          rejectAttempt(
            classifyFailure(
              1006,
              "",
              Object.assign(Error(`connection closed (${code})`), {
                code: 1006,
              }),
            ),
          );
          return;
        }
        if (this.closed || ws !== this.ws) return;
        this.onUnexpectedDisconnect();
      });
      ws.on("message", (data) => {
        if (this.closed || ws !== this.ws) return;
        let event;
        try {
          event = this.wire.read(JSON.parse(data));
        } catch {
          return runtimeFail("Invalid Gemini Live message.");
        }
        if (event.error) {
          return runtimeFail(
            "Gemini Live request failed. Check model access and quota.",
          );
        }
        if (event.setup) return this.send(this.wire.setup(this.handle));
        if (event.ready && !established) {
          established = true;
          settled = true;
          clearTimeout(timer);
          this.ready = true;
          this.finishConnect = null;
          this.screen = new ScreenStream(
            this.frame,
            (data) => this.send(this.wire.image(data)),
            (e) => runtimeFail(e.message),
          );
          this.startHeartbeat(ws);
          if (this.streaming) this.startVideo();
          resolve({ ok: true, candidate });
          return;
        }
        if (this.ready) {
          this.receive(event).catch((e) => runtimeFail(e.message));
        }
      });
    });
  }
  startHeartbeat(ws) {
    this.clearHeartbeat();
    if (typeof ws.ping !== "function") return;
    this.heartbeat = setInterval(() => {
      if (this.closed || ws !== this.ws || ws.readyState !== 1) return;
      if (this.pingPending) {
        this.pingPending = false;
        try {
          if (typeof ws.terminate === "function") ws.terminate();
          else ws.close();
        } catch {}
        return;
      }
      this.pingPending = true;
      try {
        ws.ping();
      } catch {
        this.pingPending = false;
      }
    }, 10000);
    if (this.heartbeat.unref) this.heartbeat.unref();
  }
  clearHeartbeat() {
    clearInterval(this.heartbeat);
    this.heartbeat = null;
    this.pingPending = false;
  }
  onUnexpectedDisconnect() {
    if (this.closed) return;
    if (this.guard && this.candidate) {
      this.guard.markFailure(this.candidate, "transient");
    }
    this.candidate = null;
    this.clearHeartbeat();
    clearTimeout(this.timeout);
    clearTimeout(this.timer);
    this.screen?.close();
    this.screen = null;
    this.ready = false;
    this.speaking = false;
    const ws = this.ws;
    this.ws = null;
    try {
      if (typeof ws?.terminate === "function") ws.terminate();
    } catch {}
    this.turn?.controller.abort();
    this.turn = null;
    this.onAudioDone?.();
    this.connection = null;
    if (this.reconnecting) return;
    if (!this.guard) {
      this.fail("Gemini Live disconnected. Start again to reconnect.");
      return;
    }
    this.reconnecting = true;
    this.status?.("网络连接中断，正在自动切换代理通道重连…");
    const run = (async () => {
      try {
        await delay(300);
        if (this.closed) return;
        await this.openGuarded();
        if (!this.closed) {
          this.connection = Promise.resolve();
          this.status?.("已自动切换网络通道并恢复连接");
        }
      } catch (err) {
        if (!this.closed) this.fail(err.message || "网络重连失败。");
      } finally {
        if (this.connection === run) this.connection = null;
        this.reconnecting = false;
      }
    })();
    this.connection = run;
  }
  send(message) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(message));
  }
  startVideo() {
    const screen = this.screen;
    if (!screen || screen.continuous) return;
    screen.continuous = true;
    screen.update().catch((e) => {
      if (screen === this.screen) this.fail(e.message);
    });
  }
  resumeVideo() {
    if (this.screen && !this.screen.continuous) this.startVideo();
  }
  audio(bytes) {
    if (this.closed || !this.ready) return;
    const data = Buffer.from(bytes);
    if (data.length !== this.rate / 25) return;
    if (!this.streaming) {
      this.streaming = true;
      this.startVideo();
    } else this.resumeVideo();
    // Bound the backlog on a slow uplink. Acting on seconds-old input is unsafe.
    if (this.ws.bufferedAmount > 1024 * 1024)
      return this.fail("Gemini Live upload stalled. Check your connection.");
    this.send(this.wire.audio(data.toString("base64")));
    // OpenRouter can deliver speech_stopped without a speech_started event.
    // Cancel a running batch locally while the provider detects the new turn.
    if (!this.direct && this.turn) {
      this.loud = isLoud(data) ? this.loud + 1 : 0;
      if (this.loud >= 4) this.barge();
    }
  }
  begin() {
    this.turn?.controller.abort();
    const turn = (this.turn = {
      rounds: 0,
      reply: "",
      action: false,
      multiStep: false,
      isAction: false,
      isMultiStep: false,
      goal: null,
      audio: [],
      deltas: [],
      controller: new AbortController(),
      toolRounds: 0,
      actionsDone: 0,
      nudges: 0,
    });
    this.loud = 0;
    this.arm();
    this.prepare?.();
    this.status("Thinking…");
    this.deadline(turn);
    return turn;
  }
  deadline(turn) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.turn === turn)
        this.fail("Gemini Live timed out. Start again to retry.");
    }, 30000);
  }
  async ask(text) {
    const turn = this.begin();
    applyGoal(turn, text);
    await this.connect();
    if (this.turn !== turn) return;
    const observation = waitForObservation(this.observe);
    if (this.streaming && this.screen) this.screen.continuous = true;
    const [data, context] = await Promise.all([
      this.screen.update(this.direct, true),
      observation,
    ]);
    if (this.turn !== turn) return;
    let input = text;
    if (typeof context === "string" && context.trim())
      input = `${text}\n\n[Current desktop context]\n${context.trim()}`;
    if (!this.screen.previous?.startsWith(jpeg))
      throw Error("Gemini Live needs a JPEG screen frame.");
    this.expect(turn, text);
    for (const message of this.wire.text(input, data)) this.send(message);
  }
  // Only constrain the next tool call. A transcript never triggers input by itself.
  expect(turn, raw) {
    if (turn.rounds || typeof raw !== "string") return;
    // Transcripts stream in chunks. Keep accumulating until the first tool
    // call so a chained goal is still detected from the full utterance.
    turn.heard = turn.heard ? `${turn.heard} ${raw.trim()}` : raw.trim();
    applyGoal(turn, turn.heard);
    const text = raw
      .trim()
      .replace(/[.!?]+$/, "")
      .trim();
    const step = local(text, this.language);
    turn.builtin =
      step?.action === "scroll" || /^press space$/i.test(text) ? step : null;
    turn.target = /^(?:point (?:at|to)|highlight) (?:the )?(.{1,120})$/i.exec(
      text,
    )?.[1];
    if (turn.target && this.screen?.previous) {
      turn.reading = this.findLabel(
        this.screen.previous,
        turn.target,
        turn.controller.signal,
      );
    }
  }
  findLabel(frame, text, signal) {
    return readLabel(frame, text, signal);
  }
  async receive(e) {
    if (e.resume) this.handle = e.resume.resumable ? e.resume.newHandle : null;
    if (e.renew) {
      this.renew = true;
      return this.renewIfIdle();
    }
    if (e.cost != null) this.cost?.(e.cost);
    const active = this.turn;
    if (e.audio) {
      if (active && active.action) {
        if (!active.pending) (active.audio ||= []).push(e.audio);
      } else {
        this.onAudio?.(Buffer.from(e.audio, "base64"));
      }
    }
    if (e.started) {
      this.speaking = true;
      this.resumeVideo();
    }
    if (
      e.started ||
      e.interrupted ||
      e.cancelled?.some((id) => this.turn?.pending?.has(id))
    ) {
      this.onAudioDone?.();
      this.barge();
      return;
    }
    if (e.spoken && this.streaming) {
      this.speaking = false;
      if (!this.turn) this.begin();
    }
    const turn = this.turn;
    // Never let a frame, a greeting or a late response initiate desktop input.
    if (!turn) {
      if (e.done) this.screen?.pause();
      return;
    }
    if (e.transcript && this.streaming) this.expect(turn, e.transcript);
    if (e.delta) {
      if (turn.action && turn.pending) {
        this.deadline(turn);
      } else {
        turn.reply += e.delta;
        if (turn.action) {
          (turn.deltas ||= []).push(e.delta);
          this.deadline(turn);
        } else {
          this.status(turn.reply);
          // Audio playback can outlast the transcript by more than a second.
          if (!turn.previewed && !turn.rounds && turn.reply.trim()) {
            turn.previewed = true;
            this.preview?.(turn.reply);
          }
          this.deadline(turn);
        }
      }
    }
    if (e.calls?.length) {
      if (turn.action) {
        turn.audio = [];
        turn.deltas = [];
        turn.previewed = false;
      }
      return this.execute(turn, e.calls);
    }
    if (e.complete || e.done) {
      // Native NON_BLOCKING tools close the originating model turn before
      // generating a follow-up. That completion can arrive with
      // interactionStatus still IN_PROGRESS (not a done event) and either
      // before or after the tool response was sent. Consume the toolTurn
      // flag exactly once, on the first completion of the tool cycle, so
      // the follow-up turn can never be swallowed and stall the session.
      if (turn.toolTurn) {
        turn.toolTurn = false;
        return;
      }
      if (turn.pending) return;
      if (!e.done) return;
      const instruction = this.continuation(turn);
      if (instruction) {
        this.nudge(turn, instruction);
        return;
      }
      turn.controller.abort();
      this.turn = null;
      clearTimeout(this.timer);
      this.screen?.pause();
      if (turn.action) {
        for (const chunk of turn.audio || [])
          this.onAudio?.(Buffer.from(chunk, "base64"));
        if (turn.reply.trim()) this.status(turn.reply);
        if (!turn.previewed && !turn.rounds && turn.reply.trim()) {
          turn.previewed = true;
          this.preview?.(turn.reply);
        }
      }
      this.onAudioDone?.();
      this.done(turn.reply.trim() || "Done");
      this.renewIfIdle();
    }
  }
  // The model finished a turn with words instead of work. Decide whether the
  // request still needs desktop actions and, if so, return the follow-up
  // instruction that keeps the same turn alive.
  continuation(turn) {
    if (!turn.goal || !turn.isAction) return null;
    if (turn.nudges >= maxNudges || turn.toolRounds >= maxToolRounds)
      return null;
    if (turn.toolRounds === 0)
      return `你还没有执行任何桌面操作。请立即调用 desktop 工具完成用户目标：“${turn.goal}”，不要只回复文字。`;
    if (turn.isMultiStep && turn.toolRounds < 2 && !completion.test(turn.reply))
      return "请检查最新截图，目标尚未完成，请继续调用 desktop 工具执行下一步，不要只回复文字。";
    return null;
  }
  // Re-issue the goal with the latest inline frame on the same turn. The
  // deadline is reset; a mid-nudge interrupt/barge/close aborts cleanly at
  // the turn checks below, so no continuation timer can fire afterwards.
  async nudge(turn, instruction) {
    turn.nudges++;
    this.status("继续执行…");
    try {
      if (this.streaming && this.screen) this.screen.continuous = true;
      const data = await this.screen.update(this.direct, true);
      if (this.turn !== turn) return;
      if (!this.screen.previous?.startsWith(jpeg))
        throw Error("Gemini Live needs a JPEG screen frame.");
      this.deadline(turn);
      for (const message of this.wire.text(instruction, data))
        this.send(message);
    } catch (e) {
      if (this.turn !== turn) return;
      // A failed nudge must not wedge the session; close the turn the same
      // way a normal completion would.
      turn.controller.abort();
      this.turn = null;
      clearTimeout(this.timer);
      this.screen?.pause();
      if (turn.action) {
        for (const chunk of turn.audio || [])
          this.onAudio?.(Buffer.from(chunk, "base64"));
        if (turn.reply.trim()) this.status(turn.reply);
        if (!turn.previewed && !turn.rounds && turn.reply.trim()) {
          turn.previewed = true;
          this.preview?.(turn.reply);
        }
      }
      this.onAudioDone?.();
      this.done(turn.reply.trim() || "Done");
      this.renewIfIdle();
    }
  }
  renewIfIdle() {
    if (!this.renew || this.turn || this.speaking || this.closed) return;
    this.renew = false;
    this.disconnect();
    this.connect().catch((err) => this.fail(err.message));
  }
  async execute(turn, calls) {
    if (calls.every((c) => this.seen.has(c.id))) return;
    const single = !!(turn.builtin || turn.target);
    if (single && turn.pending) return;
    if (turn.pending || turn.rounds + calls.length > 20)
      throw Error("Paused. Ask to continue.");
    const ids = new Set();
    const batches = calls.map((c) => {
      if (
        c.name !== "desktop" ||
        typeof c.id !== "string" ||
        !c.id ||
        ids.has(c.id) ||
        this.seen.has(c.id)
      )
        throw Error("Invalid Gemini Live tool call.");
      ids.add(c.id);
      return validate(c.args?.steps);
    });
    const actionSingle =
      !single &&
      !!turn.action &&
      !turn.multiStep &&
      turn.nudges === 0 &&
      calls.length === 1 &&
      batches.length === 1 &&
      isSingleStepAction(batches[0]);
    if (!this.screen.previous)
      throw Error("Waiting for a screen image. Retry your request.");
    if (single) {
      const first = batches[0][0];
      if (turn.builtin) {
        if (first.action !== turn.builtin.action)
          throw Error("Action did not match the spoken command.");
        batches[0] = validate([turn.builtin]);
      } else if (!["label", "box"].includes(first.action)) {
        throw Error("A pointing request can only draw a marker.");
      } else batches[0] = [first];
    }
    // Live providers can retry an action with a new call ID before the
    // updated screen arrives. Don't apply an identical input twice.
    const repeat =
      batches.flat().some((s) => s.action !== "wait") &&
      isDeepStrictEqual(turn.previous, batches);
    if (repeat && turn.skipped) {
      this.turn = null;
      clearTimeout(this.timer);
      this.done("Paused a repeated action. Ask to continue.");
      this.renewIfIdle();
      return;
    }
    turn.previous = batches;
    turn.skipped = repeat;
    turn.pending = ids;
    turn.toolTurn = this.direct;
    turn.rounds += calls.length;
    for (const id of ids) this.seen.add(id);
    const results = [];
    try {
      for (const [i, steps] of batches.entries()) {
        const skip = repeat || (i > 0 && single);
        let input = steps;
        if (!skip && turn.target && turn.reading) {
          const point = await turn.reading;
          if (this.turn !== turn) return;
          if (point)
            input = validate([
              { action: "label", text: turn.target, ...point },
            ]);
        }
        let output;
        if (skip) {
          output =
            "This action already ran. The duplicate was skipped. Stop and wait for a new request.";
        } else {
          // A long batch must not be killed by the 30s turn deadline
          // mid-run. The deadline is refreshed once the action returns.
          clearTimeout(this.timer);
          output = await this.act(input);
        }
        if (this.turn !== turn) return;
        turn.toolRounds++;
        if (!skip) turn.actionsDone += steps.length;
        results.push({
          id: calls[i].id,
          name: "desktop",
          response: {
            output:
              typeof output === "string" && output.trim()
                ? output
                : output
                  ? String(output)
                  : "Executed",
          },
        });
      }
      // The app already knows when an exact one-step request is complete.
      // Acknowledge it without asking the model to act or narrate again.
      if (single || actionSingle) {
        for (const message of this.wire.results(results, null, true))
          this.send(message);
        this.turn = null;
        turn.controller.abort();
        clearTimeout(this.timer);
        this.done(turn.target ? "Marked · " + turn.target : "Done");
        this.renewIfIdle();
        return;
      }
      this.arm();
      if (this.streaming) this.screen.continuous = true;
      const data = await this.screen.update(this.direct, true);
      if (this.turn !== turn) return;
      turn.pending = null;
      this.deadline(turn);
      for (const message of this.wire.results(results, data))
        this.send(message);
    } catch (e) {
      if (this.turn === turn) throw e;
    }
  }
  barge() {
    if (!this.turn) return;
    this.turn.controller.abort();
    this.turn = null;
    clearTimeout(this.timer);
    this.cancel();
    this.done("Listening…");
  }
  interrupt() {
    const active = !!(this.turn || this.speaking);
    this.turn?.controller.abort();
    this.cancel();
    this.screen?.pause();
    clearTimeout(this.timer);
    if (!active) return;
    this.turn = null;
    this.speaking = false;
    // Keep an established session and socket alive. Reconnecting here added
    // seconds of handshake latency just to interrupt a local turn.
    if (this.ws?.readyState === 1 && this.ready) {
      const signal = this.wire.cancel?.();
      if (signal) this.send(signal);
      return;
    }
    this.handle = null;
    this.disconnect();
    if (this.streaming) this.connect().catch((e) => this.fail(e.message));
  }
  disconnect() {
    this.clearHeartbeat();
    this.candidate = null;
    clearTimeout(this.timeout);
    clearTimeout(this.timer);
    this.screen?.close();
    this.screen = null;
    this.ready = false;
    this.connection = null;
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.finishConnect?.();
    this.finishConnect = null;
  }
  close() {
    this.turn?.controller.abort();
    this.closed = true;
    this.turn = null;
    this.disconnect();
    this.handle = null;
  }
  fail(message) {
    if (this.closed) return;
    this.close();
    this.error(message);
  }
}
module.exports = { Gemini, detectGoal };
