const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DEFAULT_MODEL,
  asrEndpoint,
  isBailianAsrUrl,
  transcribeBailian,
} = require("../app/bailian-asr");
const { CustomGateway } = require("../app/vercel");
const { wave } = require("../app/speech");

const clip = wave(Buffer.alloc(3200, 1), 16000);
const asrUrl =
  "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation";
const json = (data, init) => Response.json(data, init);
const reply = (message) => json({ choices: [{ message }] });

test("Bailian ASR sends the 16 kHz WAV to Qwen ASR and returns clean text", async () => {
  let seen;
  const text = await transcribeBailian(clip, {
    apiKey: "sk-bailian-test",
    language: "zh-Hans",
    request: async (url, init) => {
      seen = { url, init, body: JSON.parse(init.body) };
      return json({
        output: {
          choices: [
            {
              message: {
                content: [{ text: "打开浏览器。" }],
              },
            },
          ],
        },
      });
    },
  });
  assert.equal(text, "打开浏览器");
  assert.equal(seen.url, asrUrl);
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.redirect, "error");
  assert.equal(seen.init.headers.Authorization, "Bearer sk-bailian-test");
  assert.equal(seen.body.model, DEFAULT_MODEL);
  assert.equal(seen.body.input.messages[0].content[0].audio, clip);
  assert.deepEqual(seen.body.parameters.asr_options, {
    enable_itn: false,
    language: "zh",
  });
});

test("Bailian ASR accepts compatible-mode content strings and omits auto language", async () => {
  const text = await transcribeBailian(clip, {
    apiKey: "key",
    language: "auto",
    endpoint: asrUrl,
    request: async (url, init) => {
      assert.equal(url, asrUrl);
      const { parameters } = JSON.parse(init.body);
      assert.deepEqual(parameters.asr_options, { enable_itn: false });
      return reply({ role: "assistant", content: " Scroll down! " });
    },
  });
  assert.equal(text, "Scroll down");
});

test("Bailian ASR derives regional endpoints and validates input", async () => {
  assert.equal(
    asrEndpoint({
      baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    }),
    "https://dashscope-intl.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation",
  );
  assert.equal(
    asrEndpoint({ region: "ap-southeast-1" }),
    "https://dashscope-intl.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation",
  );
  assert.equal(
    isBailianAsrUrl("https://dashscope.aliyuncs.com/compatible-mode/v1"),
    true,
  );
  assert.equal(
    isBailianAsrUrl("https://ws-123.cn-beijing.maas.aliyuncs.com"),
    true,
  );
  assert.equal(isBailianAsrUrl("https://gateway.example.com/v1"), false);
  await assert.rejects(() => transcribeBailian(clip, {}), /API key/);
  await assert.rejects(
    () => transcribeBailian("data:text/plain;base64,aGk=", { apiKey: "key" }),
    /base64 WAV/,
  );
  await assert.rejects(
    () => transcribeBailian(undefined, { apiKey: "key" }),
    /Missing audio/,
  );
});

test("Bailian ASR maps failures without leaking the API key and honors abort", async () => {
  const secret = "sk-secret-do-not-leak";
  const request = async () =>
    json({ message: "Rejected key " + secret }, { status: 400 });
  await assert.rejects(
    () => transcribeBailian(clip, { apiKey: secret, request }),
    (error) => {
      assert.match(error.message, /returned 400/);
      assert.match(error.message, /\[redacted\]/);
      assert(!error.message.includes(secret));
      return true;
    },
  );
  for (const [status, pattern] of [
    [401, /API key/],
    [402, /credits/],
    [429, /rate limit/],
  ]) {
    await assert.rejects(
      () =>
        transcribeBailian(clip, {
          apiKey: secret,
          request: async () => new Response("{}", { status }),
        }),
      pattern,
    );
  }
  await assert.rejects(
    () =>
      transcribeBailian(clip, {
        apiKey: secret,
        request: async () =>
          json({ output: { choices: [{ message: { content: [] } }] } }),
      }),
    /no transcript/,
  );
  await assert.rejects(
    () =>
      transcribeBailian(clip, {
        apiKey: secret,
        timeoutMs: 20,
        request: (url, init) =>
          new Promise((resolve, reject) => {
            init.signal.addEventListener("abort", () =>
              reject(Object.assign(Error("aborted"), { name: "AbortError" })),
            );
          }),
      }),
    /timed out/,
  );
  const controller = new AbortController();
  const pending = transcribeBailian(clip, {
    apiKey: secret,
    signal: controller.signal,
    request: (url, init) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener("abort", () =>
          reject(Object.assign(Error("aborted"), { name: "AbortError" })),
        );
      }),
  });
  controller.abort();
  await assert.rejects(pending, (error) => error.name === "AbortError");
});

function bailianClient(request, overrides = {}) {
  return new CustomGateway(
    "sk-bailian-test",
    {
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: "qwen3-vl-plus",
      language: "zh",
      preferences: "",
      arm() {},
      cancel() {},
      status() {},
      frame: async () => "data:image/jpeg;base64,AA==",
      act: assert.fail,
      error: assert.fail,
      done: assert.fail,
      ...overrides,
    },
    request,
  );
}

test("a Bailian custom gateway skips local Whisper and transcodes voice with Bailian ASR", async () => {
  const requests = [];
  const answers = [];
  const bot = bailianClient(
    async (url, init) => {
      requests.push({ url, init });
      if (url === asrUrl) {
        assert.equal(init.headers.Authorization, "Bearer sk-bailian-test");
        const body = JSON.parse(init.body);
        assert.equal(body.model, DEFAULT_MODEL);
        assert.equal(body.input.messages[0].content[0].audio, clip);
        assert.equal(body.parameters.asr_options.language, "zh");
        return json({
          output: {
            choices: [
              { message: { content: [{ text: "Next page please." }] } },
            ],
          },
        });
      }
      assert.equal(
        url,
        "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
      );
      assert(!url.includes("/whisper") && !url.includes("/inference"));
      const body = JSON.parse(init.body);
      assert(!JSON.stringify(body).includes("input_audio"));
      const prompt = body.messages.at(-1).content[0];
      assert.equal(prompt.type, "text");
      assert.equal(prompt.text, "Next page please");
      return reply({ role: "assistant", content: "Done." });
    },
    { done: (text) => answers.push(text) },
  );
  await bot.voiceReady();
  await bot.ask(null, clip);
  assert.deepEqual(answers, ["Done."]);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, asrUrl);
});

test("a Bailian custom gateway recognizes spoken built-ins without local Whisper", async () => {
  const actions = [];
  const answers = [];
  const bot = bailianClient(
    async (url, init) => {
      assert.equal(url, asrUrl);
      assert.equal(init.redirect, "error");
      return json({
        output: {
          choices: [{ message: { content: [{ text: "打开浏览器。" }] } }],
        },
      });
    },
    {
      act: async (steps, local) => {
        actions.push({ steps, local });
      },
      done: (text) => answers.push(text),
    },
  );
  await bot.voiceReady();
  await bot.ask(null, clip);
  assert.deepEqual(actions, [
    { steps: [{ action: "open", text: "browser" }], local: true },
  ]);
  assert.deepEqual(answers, ["已完成 · 打开浏览器"]);
});

test("a Bailian URL without a key keeps the local Whisper path", async () => {
  let whisperCalls = 0;
  const bot = new CustomGateway(
    "",
    {
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: "qwen3-vl-plus",
      language: "zh",
      preferences: "",
      arm() {},
      cancel() {},
      status() {},
      frame: async () => "data:image/jpeg;base64,AA==",
      act: assert.fail,
      error: assert.fail,
      done: () => {},
    },
    async (url) => {
      if (url.endsWith("/health")) {
        whisperCalls++;
        return json({ status: "ok" });
      }
      if (url.endsWith("/inference")) {
        whisperCalls++;
        return json({ text: "Next page please." });
      }
      assert.equal(
        url,
        "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
      );
      return reply({ role: "assistant", content: "Done." });
    },
  );
  await bot.voiceReady();
  await bot.ask(null, clip);
  assert.equal(whisperCalls, 2);
});
