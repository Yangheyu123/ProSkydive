const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  ttsEndpoint,
  readTtsKey,
  ttsSettings,
  saveTtsConfig,
} = require("../app/tts-config");

function mockStorage(available = true) {
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => (available ? "dpapi" : "basic_text"),
    encryptString: (s) => Buffer.from(`enc:${s}`, "utf8"),
    decryptString: (buf) => String(buf).replace(/^enc:/, ""),
  };
}

test("ttsEndpoint supports workspace domain, public fallback and custom wss override", () => {
  assert.equal(
    ttsEndpoint({ region: "cn-beijing", workspaceId: "" }),
    "wss://dashscope.aliyuncs.com/api-ws/v1/inference",
  );
  assert.equal(
    ttsEndpoint({ region: "ap-southeast-1", workspaceId: "" }),
    "wss://dashscope-intl.aliyuncs.com/api-ws/v1/inference",
  );
  assert.equal(
    ttsEndpoint({ region: "cn-beijing", workspaceId: "ws_123" }),
    "wss://ws_123.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference",
  );
  assert.equal(
    ttsEndpoint({ endpoint: "wss://proxy.example.com/ws" }),
    "wss://proxy.example.com/ws",
  );
  assert.throws(
    () => ttsEndpoint({ endpoint: "http://example.com/ws" }),
    /wss:\/\//,
  );
  assert.throws(() => ttsEndpoint({ workspaceId: "bad/id" }), /Workspace ID/);
});

test("readTtsKey follows priority env > encrypted secret > bailian CLI config", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-bailian-"));
  const cliPath = path.join(dir, "config.json");
  fs.writeFileSync(
    cliPath,
    JSON.stringify({ api_key: "sk-from-cli", console_region: "cn-beijing" }),
  );
  const storage = mockStorage(true);
  const savedCfg = saveTtsConfig(
    {},
    { enabled: true, apiKey: "sk-saved" },
    storage,
    {},
    cliPath,
  );

  assert.equal(
    readTtsKey(savedCfg, storage, { DASHSCOPE_API_KEY: "sk-env" }, cliPath),
    "sk-env",
  );
  assert.equal(readTtsKey(savedCfg, storage, {}, cliPath), "sk-saved");
  assert.equal(readTtsKey({}, storage, {}, cliPath), "sk-from-cli");

  const view = ttsSettings({}, {}, cliPath);
  assert.equal(view.credentials.cli, true);
  assert.equal(view.credentials.saved, false);
  assert.equal(view.credentials.env, null);
  assert.equal(view.region, "cn-beijing");

  fs.rmSync(dir, { recursive: true, force: true });
});

test("saveTtsConfig allows enabling when bailian CLI key exists and blocks env key conflict", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-bailian-"));
  const cliPath = path.join(dir, "config.json");
  fs.writeFileSync(cliPath, JSON.stringify({ api_key: "sk-cli-only" }));
  const storage = mockStorage(true);

  const next = saveTtsConfig(
    {},
    { enabled: true, model: "cosyvoice-v3-flash" },
    storage,
    {},
    cliPath,
  );
  assert.equal(next.tts.enabled, true);
  assert.equal(next.tts.model, "cosyvoice-v3-flash");

  assert.throws(
    () =>
      saveTtsConfig(
        {},
        { enabled: true, apiKey: "sk-manual" },
        storage,
        { DASHSCOPE_API_KEY: "sk-env" },
        cliPath,
      ),
    /DASHSCOPE_API_KEY/,
  );

  fs.rmSync(dir, { recursive: true, force: true });
});
