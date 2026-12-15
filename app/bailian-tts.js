const crypto = require("crypto");
const WebSocket = require("ws");
const { ttsEndpoint } = require("./tts-config");

const connectTimeoutMs = 10000;
const cancelTimeoutMs = 1500;

class BailianTts {
  constructor(options = {}) {
    this.apiKey = options.apiKey || "";
    this.config = options.config || {};
    this.Socket = options.Socket || WebSocket;
    this.onAudio = options.onAudio || (() => {});
    this.onDone = options.onDone || (() => {});
    this.onError = options.onError || (() => {});
    this.ws = null;
    this.connecting = null;
    this.taskId = null;
    this.started = false;
    this.finishing = false;
    this.cancelling = false;
    this.pendingText = [];
    this.cancelTimer = null;
  }

  update({ apiKey, config } = {}) {
    const nextEndpoint = ttsEndpoint(config || this.config);
    const prevEndpoint = this.config ? ttsEndpoint(this.config) : "";
    const changed =
      (apiKey !== undefined && apiKey !== this.apiKey) ||
      nextEndpoint !== prevEndpoint;
    if (apiKey !== undefined) this.apiKey = apiKey;
    if (config !== undefined) this.config = config;
    if (changed) this.close();
  }

  ensureSocket() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN)
      return Promise.resolve(this.ws);
    if (this.connecting) return this.connecting;
    if (!this.apiKey)
      return Promise.reject(new Error("Missing Bailian API key for TTS."));
    const url = ttsEndpoint(this.config);
    this.connecting = new Promise((resolve, reject) => {
      let settled = false;
      const socket = new this.Socket(url, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
      });
      this.ws = socket;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.connecting = null;
        try {
          socket.terminate?.();
        } catch {}
        if (this.ws === socket) this.ws = null;
        reject(new Error("Bailian TTS connection timed out."));
      }, connectTimeoutMs);

      socket.on("open", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.connecting = null;
        resolve(socket);
      });

      socket.on("message", (data, isBinary) => {
        if (this.ws !== socket) return;
        this.handleMessage(data, isBinary);
      });

      socket.on("error", (err) => {
        const message = err?.message || "Bailian TTS connection failed.";
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this.connecting = null;
          if (this.ws === socket) this.ws = null;
          reject(new Error(message));
          return;
        }
        if (this.ws === socket) {
          this.resetTask();
          this.ws = null;
          this.onError(new Error(message));
        }
      });

      socket.on("close", () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this.connecting = null;
          if (this.ws === socket) this.ws = null;
          reject(new Error("Bailian TTS socket closed during handshake."));
          return;
        }
        if (this.ws === socket) {
          const hadActive = Boolean(this.taskId && !this.cancelling);
          this.resetTask();
          this.ws = null;
          if (hadActive) this.onDone();
        }
      });
    });
    return this.connecting;
  }

  sendJson(payload) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(payload));
    return true;
  }

  async start(taskId = crypto.randomUUID()) {
    if (this.taskId) this.cancel();
    this.taskId = taskId;
    this.started = false;
    this.finishing = false;
    this.cancelling = false;
    this.pendingText = [];
    try {
      await this.ensureSocket();
    } catch (err) {
      if (this.taskId === taskId) this.resetTask();
      this.onError(err);
      return false;
    }
    if (this.taskId !== taskId) return false;
    this.sendJson({
      header: {
        action: "run-task",
        task_id: taskId,
        streaming: "duplex",
      },
      payload: {
        task_group: "audio",
        task: "tts",
        function: "SpeechSynthesizer",
        model: this.config.model || "cosyvoice-v3-flash",
        parameters: {
          text_type: "PlainText",
          voice: this.config.voice || "longanyang",
          format: this.config.format || "pcm",
          sample_rate: this.config.sampleRate || 24000,
          volume: this.config.volume ?? 50,
          rate: this.config.rate ?? 1.0,
          pitch: 1.0,
        },
        input: {},
      },
    });
    return true;
  }

  text(chunk) {
    if (!this.taskId || this.cancelling || !chunk) return;
    if (!this.started) {
      this.pendingText.push(chunk);
      return;
    }
    this.sendJson({
      header: {
        action: "continue-task",
        task_id: this.taskId,
        streaming: "duplex",
      },
      payload: {
        input: { text: chunk },
      },
    });
  }

  end() {
    if (!this.taskId || this.cancelling) return;
    if (!this.started) {
      this.finishing = true;
      return;
    }
    this.finishing = true;
    this.sendJson({
      header: {
        action: "finish-task",
        task_id: this.taskId,
        streaming: "duplex",
      },
      payload: { input: {} },
    });
  }

  cancel() {
    if (!this.taskId) return;
    const taskId = this.taskId;
    this.pendingText = [];
    if (!this.started || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.close();
      return;
    }
    this.cancelling = true;
    this.sendJson({
      header: {
        action: "finish-task",
        task_id: taskId,
        streaming: "duplex",
      },
      payload: {
        input: { directive: "cancel" },
      },
    });
    clearTimeout(this.cancelTimer);
    this.cancelTimer = setTimeout(() => {
      if (this.cancelling && this.taskId === taskId) this.close();
    }, cancelTimeoutMs);
  }

  handleMessage(data, isBinary) {
    const binary = isBinary || (Buffer.isBuffer(data) && !isLikelyJson(data));
    if (binary) {
      if (!this.taskId || this.cancelling) return;
      const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (bytes.length) this.onAudio(bytes, this.taskId);
      return;
    }
    let msg;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    const header = msg?.header || {};
    if (header.task_id && this.taskId && header.task_id !== this.taskId) return;
    const event = header.event;
    if (event === "task-started") {
      if (!this.taskId) return;
      this.started = true;
      const queued = this.pendingText.splice(0);
      for (const chunk of queued) this.text(chunk);
      if (this.finishing) this.end();
      return;
    }
    if (event === "task-finished") {
      const wasCancelling = this.cancelling;
      const finishedId = this.taskId;
      this.resetTask();
      if (!wasCancelling && finishedId) this.onDone(finishedId);
      return;
    }
    if (event === "task-failed") {
      const wasCancelling = this.cancelling;
      const errMsg =
        header.error_message ||
        header.error_code ||
        "Bailian TTS synthesis failed.";
      this.resetTask();
      if (!wasCancelling) this.onError(new Error(errMsg));
    }
  }

  resetTask() {
    clearTimeout(this.cancelTimer);
    this.cancelTimer = null;
    this.taskId = null;
    this.started = false;
    this.finishing = false;
    this.cancelling = false;
    this.pendingText = [];
  }

  close() {
    this.resetTask();
    this.connecting = null;
    const socket = this.ws;
    this.ws = null;
    if (socket) {
      try {
        socket.close?.();
      } catch {
        try {
          socket.terminate?.();
        } catch {}
      }
    }
  }
}

function isLikelyJson(buf) {
  for (let i = 0; i < Math.min(buf.length, 8); i++) {
    const b = buf[i];
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue;
    return b === 0x7b;
  }
  return false;
}

module.exports = { BailianTts };
