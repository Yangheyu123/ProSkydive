const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const winApps = require("../app/win-apps");
const { createAppLauncher } = winApps;

const tempRoots = [];
process.on("exit", () => {
  for (const root of tempRoots) {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {}
  }
});

function makeTempDir(label) {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "win-apps-" + label + "-"),
  );
  tempRoots.push(root);
  return root;
}

function writeLnk(dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, "");
  return file;
}

function buildFixtureTree() {
  const root = makeTempDir("tree");
  const programs = path.join(root, "Start Menu", "Programs");
  const desktop = path.join(root, "Desktop");
  const wechat = writeLnk(path.join(programs, "WeChat"), "WeChat.lnk");
  const chrome = writeLnk(programs, "Google Chrome.lnk");
  const vscode = writeLnk(
    path.join(programs, "Visual Studio Code"),
    "Visual Studio Code.lnk",
  );
  const cloudmusic = writeLnk(
    path.join(programs, "网易云音乐"),
    "网易云音乐.lnk",
  );
  const qq = writeLnk(programs, "腾讯QQ.lnk");
  const t3code = writeLnk(programs, "T3 Code.lnk");
  const slack = writeLnk(programs, "Slack.appref-ms");
  const notepadpp = writeLnk(path.join(programs, "Notepad++"), "notepad++.lnk");
  writeLnk(programs, "PowerShell.lnk");
  writeLnk(programs, "Windows Terminal.lnk");
  writeLnk(programs, "Uninstall WeChat.lnk");
  writeLnk(programs, "WeChat help.lnk");
  writeLnk(programs, "帮助.lnk");
  writeLnk(programs, "Website.lnk");
  writeLnk(programs, "notes.txt");
  const deep = writeLnk(path.join(programs, "a", "b", "c", "d"), "deep.lnk");
  writeLnk(path.join(programs, "a", "b", "c", "d", "e"), "too-deep.lnk");
  const potplayer = writeLnk(desktop, "PotPlayer.lnk");
  return {
    root,
    programs,
    desktop,
    paths: {
      wechat,
      chrome,
      vscode,
      cloudmusic,
      qq,
      t3code,
      slack,
      notepadpp,
      deep,
      potplayer,
    },
  };
}

test("launcher exposes the documented API surface", () => {
  for (const name of [
    "createAppLauncher",
    "discoverApps",
    "findInstalledApp",
    "isBlockedApp",
    "launchInstalledApp",
    "clearAppCache",
  ]) {
    assert.equal(typeof winApps[name], "function");
  }
});

test("discoverApps scans recursively, filters junk and keeps depth within 4", () => {
  const { root, paths } = buildFixtureTree();
  const launcher = createAppLauncher({
    platform: "win32",
    roots: [
      path.join(root, "Start Menu", "Programs"),
      path.join(root, "Desktop"),
    ],
  });
  const apps = launcher.discoverApps();
  const byName = new Map(apps.map((app) => [app.name, app]));
  for (const expected of [
    "WeChat",
    "Google Chrome",
    "Visual Studio Code",
    "网易云音乐",
    "腾讯QQ",
    "T3 Code",
    "Slack",
    "notepad++",
    "deep",
    "PotPlayer",
  ]) {
    assert.ok(byName.has(expected), "missing app: " + expected);
  }
  assert.ok(!byName.has("too-deep"), "must skip depth 5 shortcuts");
  for (const junk of ["Uninstall WeChat", "WeChat help", "帮助", "Website"]) {
    assert.ok(!byName.has(junk), "junk shortcut leaked: " + junk);
  }
  assert.ok(!byName.has("notes"), "non-shortcut files are ignored");
  for (const app of apps) {
    assert.ok(path.isAbsolute(app.path));
    assert.match(app.path, /\.(?:lnk|appref-ms)$/i);
    assert.equal(typeof app.normalized, "string");
  }
  assert.equal(byName.get("Slack").path, paths.slack);
  assert.equal(byName.get("PotPlayer").path, paths.potplayer);
});

test("findInstalledApp matches exact names, aliases, prefixes and substrings", () => {
  const { root, paths } = buildFixtureTree();
  const launcher = createAppLauncher({
    platform: "win32",
    roots: [
      path.join(root, "Start Menu", "Programs"),
      path.join(root, "Desktop"),
    ],
  });
  assert.equal(launcher.findInstalledApp("WeChat").app.path, paths.wechat);
  assert.equal(launcher.findInstalledApp("微信").app.path, paths.wechat);
  assert.equal(launcher.findInstalledApp("weixin").app.path, paths.wechat);
  assert.equal(launcher.findInstalledApp("谷歌浏览器").app.path, paths.chrome);
  assert.equal(launcher.findInstalledApp("chrome").app.path, paths.chrome);
  assert.equal(
    launcher.findInstalledApp("VISUAL STUDIO CODE").app.path,
    paths.vscode,
  );
  assert.equal(launcher.findInstalledApp("代码").app.path, paths.vscode);
  assert.equal(launcher.findInstalledApp("visual").app.path, paths.vscode);
  assert.equal(launcher.findInstalledApp("网易云").app.path, paths.cloudmusic);
  assert.equal(launcher.findInstalledApp("腾讯qq").app.path, paths.qq);
  assert.equal(launcher.findInstalledApp("qq").app.path, paths.qq);
  assert.equal(launcher.findInstalledApp("t3code").app.path, paths.t3code);
  assert.equal(
    launcher.findInstalledApp("potplayer").app.path,
    paths.potplayer,
  );
  assert.equal(launcher.findInstalledApp("notepad").app.path, paths.notepadpp);
  assert.equal(launcher.findInstalledApp("deep").app.path, paths.deep);
  assert.equal(launcher.findInstalledApp("does-not-exist-xyz"), null);
  assert.equal(launcher.findInstalledApp("windows"), null);
});

test("shorter names win when scores tie", () => {
  const root = makeTempDir("tie");
  const chrome = writeLnk(root, "Chrome.lnk");
  writeLnk(root, "Chrome Beta.lnk");
  writeLnk(root, "My Chrome.lnk");
  const launcher = createAppLauncher({ platform: "win32", roots: [root] });
  assert.equal(launcher.findInstalledApp("chrome").app.path, chrome);
});

test("isBlockedApp stops terminals, system tools and injection payloads", () => {
  const blocked = [
    "cmd",
    "cmd.exe",
    "CMD",
    "powershell",
    "PowerShell.exe",
    "pwsh",
    "wt",
    "windows terminal",
    "terminal",
    "bash",
    "wsl",
    "regedit",
    "regedit.exe",
    "diskpart",
    "format",
    "shutdown",
    "taskkill",
    "wscript",
    "cscript",
    "mshta",
    "rundll32",
    "mmc",
    "命令提示符",
    "终端",
    "notepad & calc",
    "foo|bar",
    "calc;calc",
    "a`b",
    "$HOME",
    "a<b",
    "a>b",
    "a\\b",
    "a/b",
    "line\nbreak",
    "line\rbreak",
  ];
  for (const name of blocked) {
    assert.equal(winApps.isBlockedApp(name), true, "should block: " + name);
  }
  for (const name of ["notepad", "微信", "spotify", "Google Chrome", ""]) {
    assert.equal(winApps.isBlockedApp(name), false, "should allow: " + name);
  }
  const { root } = buildFixtureTree();
  const launcher = createAppLauncher({
    platform: "win32",
    roots: [path.join(root, "Start Menu", "Programs")],
  });
  const blockedResult = launcher.findInstalledApp("powershell");
  assert.equal(blockedResult.blocked, true);
  assert.match(blockedResult.error, /Blocked system\/terminal app/);
  assert.equal(blockedResult.app, undefined);
  assert.equal(
    launcher.findInstalledApp("power"),
    null,
    "blocked shortcuts never surface via prefix search",
  );
});

test("launchInstalledApp opens the matched shortcut through openPath only", async () => {
  const { root, paths } = buildFixtureTree();
  const calls = [];
  const launcher = createAppLauncher({
    platform: "win32",
    roots: [path.join(root, "Start Menu", "Programs")],
    openPath: async (target) => {
      calls.push(target);
    },
  });
  const launched = await launcher.launchInstalledApp("微信");
  assert.deepEqual(launched, {
    ok: true,
    app: { name: "WeChat", normalized: "wechat", path: paths.wechat },
  });
  assert.deepEqual(calls, [paths.wechat]);

  const missing = await launcher.launchInstalledApp("no-such-app-xyz");
  assert.deepEqual(missing, {
    ok: false,
    error: "App not found: no-such-app-xyz",
  });
  assert.equal(calls.length, 1);

  const blocked = await launcher.launchInstalledApp("cmd");
  assert.equal(blocked.ok, false);
  assert.equal(blocked.blocked, true);
  assert.match(blocked.error, /Blocked system\/terminal app/);
  assert.equal(calls.length, 1, "blocked apps never reach openPath");

  const throwing = createAppLauncher({
    platform: "win32",
    roots: [path.join(root, "Start Menu", "Programs")],
    openPath: () => {
      throw Error("boom");
    },
  });
  assert.deepEqual(await throwing.launchInstalledApp("WeChat"), {
    ok: false,
    error: "boom",
  });
  const rejecting = createAppLauncher({
    platform: "win32",
    roots: [path.join(root, "Start Menu", "Programs")],
    openPath: async () => {
      throw Error("rejected");
    },
  });
  assert.deepEqual(await rejecting.launchInstalledApp("WeChat"), {
    ok: false,
    error: "rejected",
  });
});

test("discovery results are cached for 60s until clearAppCache", () => {
  const root = makeTempDir("cache");
  writeLnk(root, "First.lnk");
  const launcher = createAppLauncher({ platform: "win32", roots: [root] });
  assert.equal(launcher.discoverApps().length, 1);
  writeLnk(root, "Second.lnk");
  assert.equal(
    launcher.discoverApps().length,
    1,
    "cache must serve stale results within the TTL",
  );
  launcher.clearAppCache();
  const refreshed = launcher.discoverApps();
  assert.equal(refreshed.length, 2);
  assert.ok(refreshed.some((app) => app.name === "Second"));
});

test(
  "real Windows Start Menu scan finds installed apps (read-only smoke)",
  {
    skip: process.platform !== "win32",
  },
  () => {
    const apps = winApps.discoverApps();
    assert.ok(apps.length > 0, "expected real shortcuts on a Windows machine");
    for (const app of apps) {
      assert.ok(app.name.length > 0);
      assert.ok(path.isAbsolute(app.path));
      assert.equal(typeof app.normalized, "string");
    }
    const junk = apps.filter((app) =>
      /uninstall|卸载|readme|help|帮助|manual|documentation|website/i.test(
        app.name,
      ),
    );
    assert.deepEqual(junk, []);
  },
);
