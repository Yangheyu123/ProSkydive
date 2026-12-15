const { Speech } = require("./speech");
const { instructions } = require("./realtime");
const {
  tool,
  flatTool,
  validate,
  normalizeSteps,
  LocalCommands,
} = require("./commands");
const { isBailianUrl } = require("./providers");

class ChatCompletions {
  constructor(key, callbacks, request = fetch) {
    Object.assign(this, callbacks);
    this.shortcuts ??= new LocalCommands();
    this.key = key;
    this.request = request;
    this.history = [];
    this.rate = this.constructor.rate;
    this.transcribing = false;
    this.speech = new Speech(
      () => {
        // Ambient noise while the local transcript is in flight must never
        // abort the request; only explicit stops or a new command may do that.
        if (this.transcribing) return false;
        this.interrupt();
        this.status("Listening…");
      },
      (audio, pending) => this.ask(null, audio, pending),
      this.prepare,
      this.rate,
    );
  }
  audio(data) {
    this.speech.push(data);
  }
  async ask(text, audio, pending) {
    this.turn?.abort();
    const { label } = this.constructor;
    const endpoint = this.constructor.endpoint ?? this.endpoint;
    const turn = pending?.controller ?? new AbortController();
    this.turn = turn;
    try {
      if (audio && this.speech.recognize) {
        // Never arm pointer/typing takeover detection while transcribing:
        // a hand resting on the mouse would abort every local request.
        this.transcribing = true;
        this.status("正在识别语音…");
        try {
          text = await this.speech.transcript(audio, turn.signal, pending);
        } finally {
          if (this.turn === turn) this.transcribing = false;
        }
        if (turn.signal.aborted) return;
        if (!text) return this.done("正在聆听…");
        this.status("听到：" + text);
        const step = this.shortcuts.match(text, this.language);
        if (step) {
          const result = await this.act(validate([step]), true);
          if (turn.signal.aborted) return;
          this.shortcuts.completed(step);
          this.done(result || "已完成 · " + text);
          return;
        }
        audio = null;
      }
      const messages = [
        { role: "system", content: instructions + "\n" + this.preferences },
        ...this.history,
      ];
      const prompt = audio
        ? {
            type: "input_audio",
            input_audio: { format: "wav", data: audio.split(",")[1] },
          }
        : { type: "text", text };
      for (let i = 0; i < 20; i++) {
        this.arm();
        this.status("Looking…");
        const url = await this.frame();
        if (turn.signal.aborted) return;
        const content = [
          i
            ? { type: "text", text: "Updated screen after your actions." }
            : prompt,
          { type: "image_url", image_url: { url } },
        ];
        messages.push({ role: "user", content });
        this.status("Thinking…");
        const res = await this.request(endpoint, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.any([turn.signal, AbortSignal.timeout(90000)]),
          headers: {
            ...(this.key ? { Authorization: "Bearer " + this.key } : {}),
            "Content-Type": "application/json",
            ...this.constructor.headers,
          },
          body: JSON.stringify({
            model: this.model,
            messages,
            tools: [
              (() => {
                const activeTool =
                  isBailianUrl(endpoint) || /qwen3-vl/i.test(this.model || "")
                    ? flatTool
                    : tool;
                return {
                  type: "function",
                  function: {
                    name: activeTool.name,
                    description: activeTool.description,
                    parameters: activeTool.parameters,
                  },
                };
              })(),
            ],
            ...this.options?.(),
          }),
        });
        if (!res.ok) {
          const friendly = {
            401: "Check your " + label + " API key.",
            402: label + " needs more credits.",
            429: label + " rate limit reached. Try again shortly.",
          }[res.status];
          if (friendly) throw Error(friendly);
          let detail = "";
          try {
            const body = await res.json();
            const message =
              body?.error?.message ??
              (typeof body?.error === "string" ? body.error : undefined);
            if (typeof message === "string") detail = message.slice(0, 160);
          } catch {}
          throw Error(
            label +
              " returned " +
              res.status +
              (detail ? ": " + detail : ". Check model availability."),
          );
        }
        const raw = (await res.json()).choices?.[0]?.message;
        if (turn.signal.aborted) return;
        if (!raw) throw Error("No response from " + label + ".");
        const message = {
          role: "assistant",
          content: raw.content ?? null,
          ...(raw.tool_calls ? { tool_calls: raw.tool_calls } : {}),
        };
        if (!message.tool_calls?.length) {
          if (typeof message.content !== "string" || !message.content.trim())
            throw Error("No answer from this model.");
          this.history = [
            ...this.history,
            { role: "user", content: text || "Previous spoken request" },
            message,
          ].slice(-6);
          this.done(message.content);
          return;
        }
        if (
          message.tool_calls.length !== 1 ||
          !message.tool_calls[0]?.id ||
          message.tool_calls[0].function?.name !== tool.name
        )
          throw Error("Unsupported tool request.");
        const call = message.tool_calls[0];
        const result = await this.act(
          validate(normalizeSteps(JSON.parse(call.function.arguments))),
        );
        if (turn.signal.aborted) return;
        content.pop();
        messages.push(message, {
          role: "tool",
          tool_call_id: call.id,
          content: result || "Executed",
        });
      }
      throw Error("Paused after 20 steps.");
    } catch (e) {
      if (!turn.signal.aborted) this.fail(e.message);
    }
  }
  interrupt() {
    this.turn?.abort();
    this.transcribing = false;
    this.speech.reset();
    this.cancel();
  }
  close() {
    this.turn?.abort();
    this.transcribing = false;
    this.speech.reset();
    this.history = [];
  }
  fail(message) {
    this.close();
    this.error(message);
  }
}
module.exports = ChatCompletions;
