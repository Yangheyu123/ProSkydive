const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const { endpoint } = require("../app/local-services");
const LocalVision = require("../app/local-vision");
const { Vercel, CustomGateway } = require("../app/vercel");
const { OpenRouter } = require("../app/openrouter");

function setup(Client, recognize) {
  const actions = [],
    signals = [],
    errors = [];
  const client = new Client(
    null,
    {
      baseUrl: "https://gateway.example.com/v1",
      arm() {},
      cancel() {},
      status() {},
      done() {},
      error: (message) => errors.push(message),
      frame: assert.fail,
      act: async (steps, local) => {
        assert.equal(local, true);
        actions.push(...steps);
      },
    },
    async (url, options) => {
      signals.push(options.signal);
      assert.equal(url, endpoint("whisper") + "/inference");
      const text = await recognize(signals.length);
      return Response.json({ text });
    },
  );
  const input = (n, loud = false) => {
    const frame = Buffer.alloc(client.rate / 25, loud ? 20 : 0);
    for (let i = 0; i < n; i++) client.audio(frame);
  };
  input(10, true);
  return { client, input, actions, signals, errors };
}

for (const Client of [LocalVision, Vercel, CustomGateway]) {
  test(
    Client.name + " transcribes locally during the pause and waits to act",
    async () => {
      const { client, input, signals, actions, errors } = setup(
        Client,
        () => "Scroll down.",
      );
      const early = client.speech.earlyBlocks;
      const pause = client.speech.pauseBlocks;
      input(early - 1);
      assert.equal(signals.length, 0);
      input(1);
      await tick();
      assert.equal(signals.length, 1);
      assert.deepEqual(actions, []);
      input(pause - early);
      await tick();
      assert.deepEqual(actions, [{ action: "scroll", dy: 600 }]);
      assert.equal(signals.length, 1);
      assert.deepEqual(errors, []);
    },
  );

  test(
    Client.name + " drops the first transcript when speech resumes",
    async () => {
      const { client, input, signals, actions, errors } = setup(Client, (n) =>
        n === 1 ? "Click." : "Scroll up.",
      );
      const pause = client.speech.pauseBlocks;
      input(client.speech.earlyBlocks + 2);
      await tick();
      // A single noisy block is ignored; sustained speech cancels the preview.
      input(2, true);
      assert.equal(signals[0].aborted, false);
      input(3, true);
      assert(signals[0].aborted);
      input(pause);
      await tick();
      assert.deepEqual(actions, [{ action: "scroll", dy: -600 }]);
      assert.equal(signals.length, 2);
      assert.deepEqual(errors, []);
    },
  );

  test(
    Client.name + " cancels a late transcript before and after the pause",
    async () => {
      const sample = setup(Client, () => "Click.");
      const { earlyBlocks, pauseBlocks } = sample.client.speech;
      for (const quiet of [earlyBlocks, pauseBlocks]) {
        const late = Promise.withResolvers();
        const { client, input, signals, actions, errors } = setup(
          Client,
          () => late.promise,
        );
        input(quiet);
        client.close();
        late.resolve("Click.");
        await tick();
        assert.equal(signals.length, 1);
        assert(signals[0].aborted);
        assert.deepEqual(actions, []);
        assert.deepEqual(errors, []);
      }
    },
  );
}

test("a failed early request retries only the completed clip", async () => {
  const { client, input, signals, actions, errors } = setup(
    LocalVision,
    (n) => {
      if (n === 1) throw Error("transient");
      return "Scroll down.";
    },
  );
  const pause = client.speech.pauseBlocks;
  input(pause - 1);
  await tick();
  assert.equal(signals.length, 1);
  input(1);
  await tick();
  assert.equal(signals.length, 2);
  assert.deepEqual(actions, [{ action: "scroll", dy: 600 }]);
  assert.deepEqual(errors, []);
});

test("long speech and repeated pauses bound the amount of early local work", async () => {
  for (const long of [true, false]) {
    const { client, input, signals, actions } = setup(
      LocalVision,
      () => "Scroll up.",
    );
    const { earlyBlocks, pauseBlocks } = client.speech;
    if (long) input(150, true);
    for (let pause = 0; pause < 4; pause++) {
      input(earlyBlocks);
      input(4, true);
    }
    await tick();
    assert.equal(signals.length, long ? 0 : 2);
    assert(signals.every((s) => s.aborted));
    assert.deepEqual(actions, []);
    input(pauseBlocks);
    await tick();
    assert.equal(signals.length, long ? 1 : 3);
    assert.deepEqual(actions, [{ action: "scroll", dy: -600 }]);
  }
});

test("a remote audio provider gets no speculative request", async () => {
  const { client, input, signals, actions } = setup(OpenRouter, assert.fail);
  input(client.speech.pauseBlocks - 1);
  await tick();
  client.close();
  assert.equal(signals.length, 0);
  assert.deepEqual(actions, []);
});

test("local transcription never arms takeover detection or lets noise abort it", async () => {
  const pending = Promise.withResolvers();
  const statuses = [],
    actions = [];
  let arms = 0,
    signal;
  const client = new Vercel(
    null,
    {
      arm() {
        arms++;
      },
      cancel() {},
      status: (s) => statuses.push(s),
      done() {},
      error: assert.fail,
      frame: assert.fail,
      act: async (steps, local) => {
        assert.equal(local, true);
        actions.push(...steps);
      },
    },
    async () => assert.fail("unexpected model request"),
  );
  client.speech.recognize = (_, s) => {
    signal = s;
    return pending.promise;
  };
  const running = client.ask(null, "data:audio/wav;base64,AA==");
  assert.equal(client.transcribing, true);
  assert.equal(arms, 0);
  assert.equal(statuses.at(-1), "正在识别语音…");
  for (let i = 0; i < 5; i++) client.audio(Buffer.alloc(client.rate / 25, 20));
  assert.equal(client.transcribing, true);
  assert.equal(signal.aborted, false);
  pending.resolve("Scroll down.");
  await running;
  assert.equal(client.transcribing, false);
  assert.equal(arms, 0);
  assert.deepEqual(actions, [{ action: "scroll", dy: 600 }]);
  assert.ok(statuses.includes("听到：Scroll down."));
});

test("an explicit stop still interrupts an in-flight local transcript", async () => {
  const pending = Promise.withResolvers();
  let signal,
    cancelled = 0;
  const client = new Vercel(
    null,
    {
      arm: assert.fail,
      cancel() {
        cancelled++;
      },
      status() {},
      done: assert.fail,
      error: assert.fail,
      frame: assert.fail,
      act: assert.fail,
    },
    async () => assert.fail("unexpected model request"),
  );
  client.speech.recognize = (_, s) => {
    signal = s;
    return pending.promise;
  };
  const running = client.ask(null, "data:audio/wav;base64,AA==");
  client.interrupt();
  assert.equal(signal.aborted, true);
  assert.equal(cancelled, 1);
  pending.resolve("Scroll down.");
  await running;
  assert.equal(client.transcribing, false);
});
