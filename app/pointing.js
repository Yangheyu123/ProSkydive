const { Worker } = require("node:worker_threads");

// Accept only an unambiguous, complete label. Never turn a match into input.
function matchLabel(words, target, width, height) {
  const clean = (text) =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const name = clean(target)
    .replace(/^(?:the )/, "")
    .replace(/ (?:button|tab|link)$/, "");
  if (name.length < 2 || /[^\x00-\x7f]/.test(target)) return null;
  const matches = [];
  let line = [];
  for (const word of words) {
    const text = clean(word.text);
    if (text) line.push({ ...word, text });
    if (!(word.flags & 2)) continue;
    if (
      line.length > 1 &&
      line[0].confidence < 0.65 &&
      /^(?:ii|ll|il|li|1)$/.test(line[0].text)
    )
      line.shift();
    if (
      line.map((w) => w.text).join(" ") === name &&
      line.every((w) => w.confidence >= 0.78)
    ) {
      const rects = line.map((w) => w.rect);
      const x = Math.round(
        (500 * (rects[0].left + rects.at(-1).right)) / width,
      );
      const y = Math.round(
        (500 *
          (Math.min(...rects.map((r) => r.top)) +
            Math.max(...rects.map((r) => r.bottom)))) /
          height,
      );
      if (x >= 0 && x <= 1000 && y >= 0 && y <= 1000) matches.push({ x, y });
    }
    line = [];
  }
  return matches.length === 1 ? matches[0] : null;
}

function defaultSpawn() {
  return new Worker(require.resolve("./label-worker"), {
    stdout: true,
    stderr: true,
    env: {},
  });
}

function defaultDecode(frame) {
  const { nativeImage } = require("electron");
  const img = nativeImage.createFromDataURL(frame);
  const { width, height } = img.getSize();
  if (!width || !height || width * height > 4_000_000) return null;
  return { width, height, data: img.toBitmap() };
}

class LabelPool {
  constructor({
    spawn = defaultSpawn,
    decode = defaultDecode,
    timeout = 700,
    idleMs = 120000,
  } = {}) {
    this.spawn = spawn;
    this.decode = decode;
    this.timeout = timeout;
    this.idleMs = idleMs;
    this.worker = null;
    this.idleTimer = null;
    this.pending = new Map();
    this.nextId = 1;
  }
  clearIdle() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }
  detach(worker) {
    worker.removeAllListeners("message");
    worker.removeAllListeners("error");
    worker.removeAllListeners("exit");
  }
  idle() {
    this.clearIdle();
    if (!this.worker || this.pending.size) return;
    this.worker.unref?.();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (!this.worker || this.pending.size) return;
      const worker = this.worker;
      this.worker = null;
      this.detach(worker);
      try {
        Promise.resolve(worker.terminate()).catch(() => {});
      } catch {}
    }, this.idleMs);
    this.idleTimer.unref?.();
  }
  ensureWorker() {
    if (this.worker) return this.worker;
    const worker = this.spawn();
    this.worker = worker;
    worker.on("message", (message) => {
      if (this.worker !== worker) return;
      const id = message?.id;
      const entry = this.pending.get(id);
      if (!entry) return;
      const words = Array.isArray(message.words) ? message.words : [];
      this.settle(
        id,
        matchLabel(words, entry.target, entry.width, entry.height),
      );
    });
    const fail = () => this.failWorker(worker);
    worker.on("error", fail);
    worker.on("exit", fail);
    return worker;
  }
  failWorker(worker) {
    if (this.worker !== worker) return;
    this.worker = null;
    this.clearIdle();
    this.detach(worker);
    try {
      Promise.resolve(worker.terminate()).catch(() => {});
    } catch {}
    for (const id of [...this.pending.keys()]) this.settle(id, null);
  }
  settle(id, point) {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    entry.signal?.removeEventListener("abort", entry.cancel);
    entry.resolve(point);
    if (!this.pending.size) this.idle();
  }
  read(frame, target, signal) {
    if (!frame || signal?.aborted) return Promise.resolve(null);
    let image;
    try {
      image = this.decode(frame);
    } catch {
      return Promise.resolve(null);
    }
    if (!image || !image.width || !image.height) return Promise.resolve(null);
    if (image.width * image.height > 4_000_000) return Promise.resolve(null);
    const { width, height, data } = image;
    return new Promise((resolve) => {
      let worker;
      try {
        worker = this.ensureWorker();
      } catch {
        resolve(null);
        return;
      }
      const id = this.nextId++;
      const entry = {
        target,
        width,
        height,
        resolve,
        timer: null,
        signal,
        cancel: null,
      };
      const cancel = () => this.settle(id, null);
      entry.cancel = cancel;
      this.pending.set(id, entry);
      this.clearIdle();
      worker.ref?.();
      entry.timer = setTimeout(cancel, this.timeout);
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        worker.postMessage({ id, width, height, data });
      } catch {
        this.failWorker(worker);
      }
    });
  }
  close() {
    this.clearIdle();
    const worker = this.worker;
    this.worker = null;
    for (const id of [...this.pending.keys()]) this.settle(id, null);
    if (!worker) return Promise.resolve();
    this.detach(worker);
    try {
      return Promise.resolve(worker.terminate()).catch(() => {});
    } catch {
      return Promise.resolve();
    }
  }
}

const pool = new LabelPool();
function readLabel(frame, target, signal) {
  return pool.read(frame, target, signal);
}
function closeLabelWorker() {
  return pool.close();
}
module.exports = {
  matchLabel,
  readLabel,
  closeLabelWorker,
  LabelPool,
};
