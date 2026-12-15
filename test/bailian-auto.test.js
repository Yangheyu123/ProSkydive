const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  isBailianUrl,
  readKey,
  credentials,
  applyBailianDefaults,
} = require("../app/providers");

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s),
  decryptString: (b) => b.toString(),
};

function withCliConfig(data, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-bailian-auto-"));
  const previous = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
  };
  try {
    fs.mkdirSync(path.join(dir, ".bailian"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, ".bailian", "config.json"),
      JSON.stringify(data),
    );
    process.env.HOME = dir;
    process.env.USERPROFILE = dir;
    return fn();
  } finally {
    if (previous.HOME === undefined) delete process.env.HOME;
    else process.env.HOME = previous.HOME;
    if (previous.USERPROFILE === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previous.USERPROFILE;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("isBailianUrl only accepts DashScope and MaaS hosts", () => {
  for (const url of [
    "https://dashscope.aliyuncs.com/compatible-mode/v1",
    "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    "https://coding.dashscope.aliyuncs.com/v1",
    "https://ws_123.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
  ])
    assert.equal(isBailianUrl(url), true, url);
  for (const url of [
    undefined,
    "",
    "invalid",
    "https://gateway.example.com/v1",
    "https://evil-dashscope.aliyuncs.com/v1",
    "https://dashscope.aliyuncs.com.evil.example/v1",
    "https://maas.aliyuncs.com/v1",
  ])
    assert.equal(isBailianUrl(url), false, String(url));
});

test("readKey reads the Bailian CLI key only for Bailian URLs", () => {
  withCliConfig({ api_key: "sk-from-bailian-cli" }, () => {
    const cn = {
      provider: "custom",
      customBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    };
    assert.equal(readKey("custom", cn, storage, {}), "sk-from-bailian-cli");
    assert.equal(credentials(cn, {}).custom.cli, true);

    const intl = {
      provider: "custom",
      customBaseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    };
    assert.equal(readKey("custom", intl, storage, {}), "sk-from-bailian-cli");
    assert.equal(credentials(intl, {}).custom.cli, true);

    const other = {
      provider: "custom",
      customBaseUrl: "https://gateway.example.com/v1",
    };
    assert.equal(readKey("custom", other, storage, {}), "");
    assert.equal(credentials(other, {}).custom.cli, false);

    const env = {
      OPENSKY_CUSTOM_API_KEY: "sk-env",
      OPENSKY_CUSTOM_BASE_URL: cn.customBaseUrl,
    };
    assert.equal(readKey("custom", cn, storage, env), "sk-env");
    assert.equal(
      readKey("custom", cn, storage, {
        OPENSKY_CUSTOM_API_KEY: "sk-env",
        OPENSKY_CUSTOM_BASE_URL: "https://gateway.example.com/v1",
      }),
      "",
    );
  });
});

test("applyBailianDefaults preconfigures VLM and TTS when unconfigured", () => {
  withCliConfig({ api_key: "sk-cli", console_region: "cn-beijing" }, () => {
    const next = applyBailianDefaults(
      { models: { api: "gpt-existing" }, tts: { volume: 80 } },
      {},
    );
    assert.equal(next.provider, "bailian");
    assert.equal(next.models.bailian, "qwen3.8-omni-flash-realtime");
    assert.equal(
      next.customBaseUrl,
      "https://dashscope.aliyuncs.com/compatible-mode/v1",
    );
    assert.equal(next.models.custom, "qwen3-vl-plus");
    assert.equal(next.models.api, "gpt-existing");
    assert.equal(next.language, "zh");
    assert.equal(next.onboarded, true);
    assert.equal(next.tts.enabled, true);
    assert.equal(next.tts.model, "cosyvoice-v3-flash");
    assert.equal(next.tts.voice, "longanyang");
    assert.equal(next.tts.region, "cn-beijing");
    assert.equal(next.tts.stream, true);
    assert.equal(next.tts.volume, 80);
  });
});

test("applyBailianDefaults uses the Singapore endpoint and region", () => {
  withCliConfig({ api_key: "sk-cli", console_region: "ap-southeast-1" }, () => {
    const next = applyBailianDefaults({}, {});
    assert.equal(
      next.customBaseUrl,
      "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    );
    assert.equal(next.tts.region, "ap-southeast-1");
  });
});

test("applyBailianDefaults prefers a valid CLI base_url and normalizes root hosts", () => {
  withCliConfig(
    {
      api_key: "sk-cli",
      console_region: "cn-beijing",
      base_url: "https://dashscope.aliyuncs.com",
    },
    () => {
      assert.equal(
        applyBailianDefaults({}, {}).customBaseUrl,
        "https://dashscope.aliyuncs.com/compatible-mode/v1",
      );
    },
  );
  withCliConfig(
    {
      api_key: "sk-cli",
      console_region: "cn-beijing",
      base_url: "https://coding.dashscope.aliyuncs.com",
    },
    () => {
      assert.equal(
        applyBailianDefaults({}, {}).customBaseUrl,
        "https://coding.dashscope.aliyuncs.com/v1",
      );
    },
  );
  withCliConfig(
    {
      api_key: "sk-cli",
      console_region: "cn-beijing",
      base_url: "https://coding.dashscope.aliyuncs.com/v1/",
    },
    () => {
      assert.equal(
        applyBailianDefaults({}, {}).customBaseUrl,
        "https://coding.dashscope.aliyuncs.com/v1",
      );
    },
  );
  withCliConfig(
    {
      api_key: "sk-cli",
      console_region: "cn-beijing",
      base_url: "https://gateway.example.com/v1",
    },
    () => {
      assert.equal(
        applyBailianDefaults({}, {}).customBaseUrl,
        "https://dashscope.aliyuncs.com/compatible-mode/v1",
      );
    },
  );
});

test("applyBailianDefaults migrates the legacy auto-selected model", () => {
  withCliConfig({ api_key: "sk-cli", console_region: "cn-beijing" }, () => {
    const legacy = {
      provider: "custom",
      customBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      models: { custom: "qwen-vl-max" },
      onboarded: true,
    };
    const next = applyBailianDefaults(legacy, {});
    assert.equal(next.models.custom, "qwen3-vl-plus");
    const explicit = {
      ...legacy,
      models: { custom: "qwen3-vl-plus" },
    };
    assert.deepEqual(applyBailianDefaults(explicit, {}), explicit);
  });
});

test("applyBailianDefaults never overrides existing config or the skip flag", () => {
  withCliConfig({ api_key: "sk-cli", console_region: "cn-beijing" }, () => {
    const chosen = { provider: "gemini", onboarded: false };
    assert.deepEqual(applyBailianDefaults(chosen, {}), chosen);

    const onboarded = { onboarded: true };
    assert.deepEqual(applyBailianDefaults(onboarded, {}), onboarded);

    const envKey = { GEMINI_API_KEY: "google" };
    assert.deepEqual(applyBailianDefaults({}, envKey), {});

    assert.deepEqual(
      applyBailianDefaults({}, { OPENSKY_SKIP_BAILIAN_AUTO: "1" }),
      {},
    );
  });
  withCliConfig({ console_region: "cn-beijing" }, () => {
    assert.deepEqual(applyBailianDefaults({}, {}), {});
  });
});
