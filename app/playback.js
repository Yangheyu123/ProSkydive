class TtsPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.offset = 0;
    this.carry = null;
    this.ending = false;
    this.hasPlayed = false;
    this.fadeLeft = 0;
    this.fadeTotal = Math.max(1, Math.round(sampleRate * 0.005));
    this.lastSample = 0;
    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "audio" && msg.chunk) {
        this.pushBytes(msg.chunk);
      } else if (msg.type === "end") {
        this.ending = true;
        if (!this.queue.length) {
          this.ending = false;
          this.hasPlayed = false;
          this.port.postMessage({ type: "drained" });
        }
      } else if (msg.type === "stop") {
        this.queue = [];
        this.offset = 0;
        this.carry = null;
        this.ending = false;
        if (this.hasPlayed && Math.abs(this.lastSample) > 0.0001) {
          this.fadeLeft = this.fadeTotal;
        }
        this.hasPlayed = false;
      }
    };
  }

  pushBytes(raw) {
    let bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    if (!bytes.length) return;
    if (this.carry !== null) {
      const merged = new Uint8Array(bytes.length + 1);
      merged[0] = this.carry;
      merged.set(bytes, 1);
      bytes = merged;
      this.carry = null;
    }
    if (bytes.length % 2 === 1) {
      this.carry = bytes[bytes.length - 1];
      bytes = bytes.subarray(0, bytes.length - 1);
    }
    if (!bytes.length) return;
    const count = bytes.length >> 1;
    const samples = new Int16Array(count);
    for (let i = 0; i < count; i++) {
      const lo = bytes[i * 2];
      const hi = bytes[i * 2 + 1];
      let val = (hi << 8) | lo;
      if (val >= 0x8000) val -= 0x10000;
      samples[i] = val;
    }
    this.queue.push(samples);
    this.hasPlayed = true;
  }

  process(_inputs, outputs) {
    const out = outputs[0]?.[0];
    if (!out) return true;
    for (let i = 0; i < out.length; i++) {
      if (this.fadeLeft > 0) {
        this.fadeLeft -= 1;
        out[i] = this.lastSample * (this.fadeLeft / this.fadeTotal);
        if (this.fadeLeft === 0) this.lastSample = 0;
        continue;
      }
      if (!this.queue.length) {
        out[i] = 0;
        this.lastSample = 0;
        continue;
      }
      const head = this.queue[0];
      const sample = head[this.offset++] / 32768;
      out[i] = sample;
      this.lastSample = sample;
      if (this.offset >= head.length) {
        this.queue.shift();
        this.offset = 0;
      }
    }
    if (this.ending && !this.queue.length) {
      this.ending = false;
      this.hasPlayed = false;
      this.port.postMessage({ type: "drained" });
    }
    return true;
  }
}

registerProcessor("tts-player", TtsPlayer);
