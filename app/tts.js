const crypto = require("crypto");
const { BailianTts } = require("./bailian-tts");

const maxChunkChars = 120;
const minChunkChars = 24;

function cleanText(raw) {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/\|/g, " ")
    .replace(/[*_~]+/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

function splitReadyChunks(buffer) {
  const chunks = [];
  let rest = buffer;
  while (rest.length) {
    const sentenceMatch = rest.match(
      /^([\s\S]*?(?:[。！？!?；;\n]+|\.(?=\s|$)))/,
    );
    if (sentenceMatch && sentenceMatch[1].trim()) {
      chunks.push(sentenceMatch[1].trim());
      rest = rest.slice(sentenceMatch[1].length);
      continue;
    }
    if (rest.length >= maxChunkChars) {
      const slice = rest.slice(0, maxChunkChars);
      let cut = Math.max(
        slice.lastIndexOf("，"),
        slice.lastIndexOf(","),
        slice.lastIndexOf("："),
        slice.lastIndexOf(":"),
        slice.lastIndexOf("、"),
        slice.lastIndexOf(" "),
      );
      if (cut < minChunkChars) cut = maxChunkChars;
      else cut += 1;
      const part = rest.slice(0, cut).trim();
      if (part) chunks.push(part);
      rest = rest.slice(cut);
      continue;
    }
    break;
  }
  return { chunks, rest };
}

class SpeechOutput {
  constructor(options = {}) {
    this.emit = options.emit || (() => {});
    this.onStateChange = options.onStateChange || (() => {});
    this.onError = options.onError || (() => {});
    this.createClient =
      options.createClient || ((opts) => new BailianTts(opts));
    this.getConfig = options.getConfig || (() => ({ enabled: false }));
    this.getKey = options.getKey || (() => "");
    this.client = null;
    this.turnId = 0;
    this.activeTurn = 0;
    this.activeTaskId = null;
    this.taskStarted = false;
    this.active = false;
    this.playing = false;
    this.guardActive = false;
    this.guardTimer = null;
    this.rawAccumulated = "";
    this.sentClean = "";
    this.pendingBuffer = "";
    this.startPromise = null;
  }

  isEnabled() {
    const cfg = this.getConfig();
    return Boolean(cfg?.enabled && this.getKey());
  }

  gating() {
    return this.playing || this.guardActive;
  }

  ensureClient() {
    const cfg = this.getConfig();
    const apiKey = this.getKey();
    if (!this.client) {
      this.client = this.createClient({
        apiKey,
        config: cfg,
        onAudio: (chunk, taskId) => this.handleAudio(chunk, taskId),
        onDone: (taskId) => this.handleSynthesisDone(taskId),
        onError: (err) => this.handleError(err),
      });
    } else {
      this.client.update?.({ apiKey, config: cfg });
    }
    return this.client;
  }

  beginTurn() {
    this.stop();
    this.turnId += 1;
    this.activeTurn = this.turnId;
    this.activeTaskId = null;
    this.taskStarted = false;
    this.rawAccumulated = "";
    this.sentClean = "";
    this.pendingBuffer = "";
    this.startPromise = null;
    return this.activeTurn;
  }

  delta(piece) {
    if (!piece || !this.isEnabled()) return;
    const cfg = this.getConfig();
    if (cfg.stream === false) return;
    if (!this.activeTurn) this.beginTurn();
    this.rawAccumulated += piece;
    this.flushIncremental(false);
  }

  finish(finalText) {
    if (!this.isEnabled()) return false;
    const cleanFinal = cleanText(finalText);
    if (!cleanFinal) {
      if (this.taskStarted) this.client?.end();
      return false;
    }
    if (!this.activeTurn) this.beginTurn();
    let remaining = cleanFinal;
    if (this.sentClean && cleanFinal.startsWith(this.sentClean)) {
      remaining = cleanFinal.slice(this.sentClean.length).trim();
    } else if (this.sentClean && this.sentClean.includes(cleanFinal)) {
      remaining = "";
    }
    if (remaining) {
      this.pendingBuffer =
        (this.pendingBuffer ? `${this.pendingBuffer} ` : "") + remaining;
      this.sentClean = cleanFinal;
    }
    const toSend = this.pendingBuffer.trim();
    this.pendingBuffer = "";
    if (toSend) {
      this.startIfNeeded();
      this.client?.text(toSend);
    }
    if (this.taskStarted) {
      this.client?.end();
      return true;
    }
    return false;
  }

  flushIncremental(force) {
    const cleanAll = cleanText(this.rawAccumulated);
    if (!cleanAll) return;
    let added = cleanAll;
    if (this.sentClean && cleanAll.startsWith(this.sentClean)) {
      added = cleanAll.slice(this.sentClean.length);
    } else if (this.sentClean) {
      return;
    }
    const combined = this.pendingBuffer + added;
    if (force) {
      const text = combined.trim();
      this.pendingBuffer = "";
      if (text) {
        this.sentClean = cleanAll;
        this.startIfNeeded();
        this.client?.text(text);
      }
      return;
    }
    const { chunks, rest } = splitReadyChunks(combined);
    if (!chunks.length) {
      this.pendingBuffer = combined;
      this.sentClean = cleanAll;
      return;
    }
    this.pendingBuffer = rest;
    this.sentClean = cleanAll;
    this.startIfNeeded();
    for (const chunk of chunks) {
      this.client?.text(chunk);
    }
  }

  startIfNeeded() {
    if (this.taskStarted) return;
    const turn = this.activeTurn;
    const taskId = crypto.randomUUID();
    this.activeTaskId = taskId;
    this.taskStarted = true;
    this.active = true;
    this.playing = true;
    clearTimeout(this.guardTimer);
    this.guardTimer = null;
    this.guardActive = false;
    this.onStateChange(true);
    this.emit("start", {
      turn,
      sampleRate: this.getConfig().sampleRate || 24000,
    });
    const client = this.ensureClient();
    this.startPromise = Promise.resolve(client.start(taskId)).catch((err) => {
      if (this.activeTurn === turn) this.handleError(err);
    });
  }

  handleAudio(chunk, taskId) {
    if (
      !this.active ||
      (taskId && this.activeTaskId && taskId !== this.activeTaskId)
    )
      return;
    this.emit("audio", { turn: this.activeTurn, chunk });
  }

  handleSynthesisDone(taskId) {
    if (
      !this.active ||
      (taskId && this.activeTaskId && taskId !== this.activeTaskId)
    )
      return;
    this.emit("end", { turn: this.activeTurn });
  }

  onPlaybackEnded(turn) {
    if (turn !== this.activeTurn) return;
    this.active = false;
    this.playing = false;
    this.activeTaskId = null;
    this.taskStarted = false;
    this.onStateChange(false);
    const guardMs = this.getConfig().echoGuardMs ?? 420;
    this.guardActive = true;
    clearTimeout(this.guardTimer);
    this.guardTimer = setTimeout(() => {
      this.guardActive = false;
      this.guardTimer = null;
    }, guardMs);
  }

  handleError(err) {
    const turn = this.activeTurn;
    this.active = false;
    this.playing = false;
    this.activeTaskId = null;
    this.taskStarted = false;
    this.onStateChange(false);
    if (turn) this.emit("stop", { turn });
    this.onError(err);
  }

  stop() {
    const prevTurn = this.activeTurn;
    const wasActive = this.active || this.playing || this.taskStarted;
    clearTimeout(this.guardTimer);
    this.guardTimer = null;
    this.guardActive = false;
    this.active = false;
    this.playing = false;
    this.activeTaskId = null;
    this.taskStarted = false;
    this.rawAccumulated = "";
    this.sentClean = "";
    this.pendingBuffer = "";
    this.turnId += 1;
    this.activeTurn = 0;
    this.client?.cancel();
    if (wasActive) {
      this.emit("stop", { turn: prevTurn });
      this.onStateChange(false);
    }
  }

  close() {
    this.stop();
    this.client?.close();
    this.client = null;
  }
}

module.exports = {
  SpeechOutput,
  cleanText,
  splitReadyChunks,
};
