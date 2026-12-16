// Windows app discovery scans real Start Menu shortcuts instead of a hardcoded
// whitelist. Dangerous terminals and system tools are always blocked, and no
// query is ever interpolated into a shell: shortcuts open through openPath.
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

const CACHE_TTL_MS = 60_000;
const MAX_DEPTH = 4;
const SHORTCUT_EXTENSIONS = new Set([".lnk", ".appref-ms"]);
const JUNK_PATTERN =
  /uninstall|卸载|readme|help|帮助|manual|documentation|website/i;
const INJECTION_PATTERN = /[;&|`$<>\\/\r\n]/;

const blockedNames = [
  "cmd",
  "command",
  "command prompt",
  "命令提示符",
  "powershell",
  "powershell_ise",
  "windows powershell",
  "pwsh",
  "wt",
  "windows terminal",
  "terminal",
  "终端",
  "bash",
  "sh",
  "zsh",
  "wsl",
  "regedit",
  "regedt32",
  "reg",
  "regsvr32",
  "diskpart",
  "format",
  "shutdown",
  "taskkill",
  "wscript",
  "cscript",
  "mshta",
  "rundll32",
  "mmc",
  "net",
  "netsh",
  "sc",
  "schtasks",
  "certutil",
  "bitsadmin",
  "bcdedit",
  "vssadmin",
  "icacls",
  "takeown",
  "del",
  "erase",
  "rd",
  "rmdir",
  "diskraid",
];
const blockedApps = new Set(blockedNames.map((name) => normalizeName(name)));

const aliasGroups = [
  ["wechat", "weixin", "微信"],
  ["edge", "microsoft edge", "edge浏览器", "微软浏览器", "微软edge"],
  ["chrome", "google chrome", "chrome浏览器", "谷歌浏览器", "谷歌chrome"],
  ["vscode", "vs code", "visual studio code", "代码", "代码编辑器"],
  ["feishu", "lark", "飞书"],
  ["dingtalk", "钉钉"],
  ["cloudmusic", "netease cloud music", "网易云", "网易云音乐"],
  ["wps", "wps office"],
  ["qq", "tencent qq", "腾讯qq"],
  ["steam"],
  ["notion"],
  ["obsidian"],
  ["potplayer"],
  ["t3 code", "t3code"],
].map((group) => group.map((token) => normalizeName(token)));
const aliasIndex = new Map();
for (const group of aliasGroups) {
  for (const token of group) {
    if (token && !aliasIndex.has(token)) aliasIndex.set(token, group);
  }
}

function normalizeName(value) {
  return String(value ?? "")
    .replace(/\.(?:lnk|appref-ms|exe)$/i, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function isBlockedApp(name) {
  const raw = String(name ?? "");
  if (INJECTION_PATTERN.test(raw)) return true;
  return blockedApps.has(normalizeName(raw));
}

function expandAliases(query) {
  const group = aliasIndex.get(query);
  return group ? new Set([...group, query]) : new Set([query]);
}

function defaultRoots(env = process.env) {
  const candidates = [
    env.ProgramData &&
      path.join(
        env.ProgramData,
        "Microsoft",
        "Windows",
        "Start Menu",
        "Programs",
      ),
    env.APPDATA &&
      path.join(env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs"),
    env.USERPROFILE && path.join(env.USERPROFILE, "Desktop"),
    env.PUBLIC && path.join(env.PUBLIC, "Desktop"),
  ];
  return candidates.filter(Boolean);
}

function walkDirectory(dir, depth, apps) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (depth < MAX_DEPTH) walkDirectory(full, depth + 1, apps);
      continue;
    }
    if (!SHORTCUT_EXTENSIONS.has(path.extname(entry.name).toLowerCase()))
      continue;
    if (JUNK_PATTERN.test(entry.name)) continue;
    const name = entry.name.replace(/\.(?:lnk|appref-ms)$/i, "");
    apps.push({ name, normalized: normalizeName(name), path: full });
  }
}

function bestMatch(query, apps) {
  const q = normalizeName(query);
  if (!q) return null;
  const aliases = expandAliases(q);
  let best = null;
  for (const app of apps) {
    const name = app.normalized;
    if (!name || blockedApps.has(name)) continue;
    let tier;
    if (name === q) tier = 1;
    else if (aliases.has(name)) tier = 2;
    else if (name.startsWith(q)) tier = 3;
    else if (name.includes(q) || q.includes(name)) tier = 4;
    else continue;
    if (
      !best ||
      tier < best.tier ||
      (tier === best.tier &&
        (name.length < best.app.normalized.length ||
          (name.length === best.app.normalized.length &&
            app.path < best.app.path)))
    ) {
      best = { tier, app };
    }
  }
  return best ? best.app : null;
}

function defaultOpenPath(target) {
  return new Promise((resolve, reject) => {
    let shell;
    try {
      shell = require("electron").shell;
    } catch {}
    if (shell && typeof shell.openPath === "function") {
      shell.openPath(target).then((error) => {
        if (error) reject(Error(String(error)));
        else resolve();
      });
      return;
    }
    const child = spawn("explorer.exe", [target], {
      stdio: "ignore",
      detached: true,
    });
    child.once("error", () => reject(Error("Could not open " + target)));
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

function createAppLauncher(options = {}) {
  const platform = options.platform ?? process.platform;
  const roots = options.roots
    ? [...options.roots]
    : platform === "win32"
      ? defaultRoots()
      : [];
  const openPath = options.openPath ?? defaultOpenPath;
  let cache = null;

  function discoverApps() {
    if (cache && cache.expires > Date.now()) return cache.apps;
    const apps = [];
    const seen = new Set();
    for (const root of roots) {
      walkDirectory(root, 0, apps);
    }
    const unique = apps.filter((app) => {
      const key = app.path.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    cache = { apps: unique, expires: Date.now() + CACHE_TTL_MS };
    return unique;
  }

  function clearAppCache() {
    cache = null;
  }

  function findInstalledApp(query) {
    const raw = String(query ?? "").trim();
    if (isBlockedApp(raw)) {
      return {
        blocked: true,
        error: "Blocked system/terminal app: " + raw,
      };
    }
    const match = bestMatch(raw, discoverApps());
    return match ? { app: match } : null;
  }

  async function launchInstalledApp(query, overrides = {}) {
    const open = overrides.openPath ?? openPath;
    const found = findInstalledApp(query);
    if (found && found.blocked) {
      return { ok: false, blocked: true, error: found.error };
    }
    if (!found || !found.app) {
      return {
        ok: false,
        error: "App not found: " + String(query ?? "").trim(),
      };
    }
    try {
      await open(found.app.path);
    } catch (error) {
      return {
        ok: false,
        error: error && error.message ? error.message : "Launch failed",
      };
    }
    return { ok: true, app: found.app };
  }

  return {
    discoverApps,
    findInstalledApp,
    isBlockedApp,
    launchInstalledApp,
    clearAppCache,
  };
}

const defaultLauncher = createAppLauncher();

module.exports = {
  createAppLauncher,
  discoverApps: defaultLauncher.discoverApps,
  findInstalledApp: defaultLauncher.findInstalledApp,
  isBlockedApp: defaultLauncher.isBlockedApp,
  launchInstalledApp: defaultLauncher.launchInstalledApp,
  clearAppCache: defaultLauncher.clearAppCache,
};
