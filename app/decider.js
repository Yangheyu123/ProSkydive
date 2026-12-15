const CHINESE_FILLER_CHARS =
  /^[\u55ef\u554a\u54e6\u5443\u54c8\u5475\u5514\u5594\u5662\u989d\u8bf6\u5509\u54ce\u563f\u563b\u5440\u54c7\u5450\u5462\u5427\u561b\u5600\u5583\u54fc\u5582\u55f3\u54df\u54af\u5466]+$/u;

const ENGLISH_FILLER_TOKENS = new Set([
  "um",
  "umm",
  "ummm",
  "uh",
  "uhh",
  "uhhh",
  "hmm",
  "hmmm",
  "hm",
  "mm",
  "mmm",
  "mhm",
  "mhmm",
  "ah",
  "ahh",
  "oh",
  "ohh",
  "eh",
  "er",
  "erm",
  "huh",
  "aha",
  "ooh",
  "uh-huh",
  "uhhuh",
  "mm-hmm",
  "mmhmm",
]);

const CHINESE_STOP_PHRASES = new Set([
  "停",
  "停止",
  "停下",
  "停下来",
  "停一下",
  "停手",
  "停停停",
  "别动",
  "别动了",
  "不要动",
  "别点了",
  "别弄了",
  "别操作了",
  "别继续了",
  "取消",
  "取消了",
  "取消吧",
  "取消任务",
  "取消操作",
  "算了",
  "算了吧",
  "算了算了",
  "不用了",
  "不要了",
  "急停",
  "暂停",
  "不用继续了",
  "不要继续了",
]);

const ENGLISH_STOP_PHRASES = new Set([
  "stop",
  "stop it",
  "stop now",
  "stop all",
  "stop everything",
  "stop the task",
  "cancel",
  "cancel it",
  "cancel that",
  "cancel all",
  "cancel everything",
  "cancel the task",
  "cancel the operation",
  "abort",
  "abort it",
  "abort that",
  "abort the task",
  "abort the operation",
  "never mind",
  "nevermind",
  "never mind that",
  "nevermind that",
  "forget it",
  "nvm",
]);

const INSTANT_STEPS = new Map([
  ["向下滚动", { action: "scroll", dy: 600 }],
  ["往下滚", { action: "scroll", dy: 600 }],
  ["下滑", { action: "scroll", dy: 600 }],
  ["scroll down", { action: "scroll", dy: 600 }],
  ["向上滚动", { action: "scroll", dy: -600 }],
  ["往上滚", { action: "scroll", dy: -600 }],
  ["上滑", { action: "scroll", dy: -600 }],
  ["scroll up", { action: "scroll", dy: -600 }],
  ["复制", { action: "press", text: "primary+c" }],
  ["copy", { action: "press", text: "primary+c" }],
  ["粘贴", { action: "press", text: "primary+v" }],
  ["paste", { action: "press", text: "primary+v" }],
  ["剪切", { action: "press", text: "primary+x" }],
  ["cut", { action: "press", text: "primary+x" }],
  ["全选", { action: "press", text: "primary+a" }],
  ["撤销", { action: "press", text: "primary+z" }],
  ["重做", { action: "press", text: "primary+shift+z" }],
  ["保存", { action: "press", text: "primary+s" }],
  ["save", { action: "press", text: "primary+s" }],
  ["查找", { action: "press", text: "primary+f" }],
  ["刷新页面", { action: "press", text: "primary+r" }],
  ["刷新", { action: "press", text: "primary+r" }],
  ["新标签页", { action: "press", text: "primary+t" }],
  ["新建标签页", { action: "press", text: "primary+t" }],
  ["关闭标签页", { action: "press", text: "primary+w" }],
  ["下一个标签页", { action: "press", text: "ctrl+tab" }],
  ["上一个标签页", { action: "press", text: "ctrl+shift+tab" }],
  ["点击", { action: "click" }],
  ["双击", { action: "double_click" }],
  ["右键", { action: "right_click" }],
]);

const CHINESE_TASK_ACTION =
  /(?:打开|开启|启动|关掉|关闭|退出|切换|切到|点击|点一下|点开|点下|双击|右键|按一下|按下|输入|填写|填入|写入|写进|写到|打字|搜索|搜一下|搜下|搜一搜|帮我搜|查一下|查查|查找|查询|截屏|截图|截个图|录屏|录制|滚动|滑动|拖拽|拖动|最小化|最大化|全屏|复制|粘贴|剪切|保存|刷新|新建标签|关闭标签|回到|后退|前进|访问|浏览|导航|查看|帮我点|帮我打开|帮我关|帮我填|帮我写|帮我输入|把[^。.!?！？]{0,24}(?:写|填|输入|复制|粘贴|拖|拖到|放到|移到))/u;

const CHINESE_SCREEN_REFERENCE =
  /(?:屏幕|界面|当前屏幕|当前窗口|这个窗口|那个窗口|这个按钮|那个按钮|输入框|标签页|任务栏|鼠标|键盘|光标|图标|桌面|网页|页面|浏览器里|记事本里|文件管理器)/u;

const CHINESE_SCREEN_DEICTIC =
  /(?:(?:屏幕|界面|页面|窗口|桌面)(?:上|里|中)?(?:的)?(?:这个|那个|这|那|内容|显示|写|是)|(?:这个|那个)(?:按钮|窗口|输入框|图标|页面|标签|应用)|(?:看|读|念|瞧)(?:一下|一眼|看|下)?(?:这个|那个|这里|那里))/u;

const ENGLISH_TASK_IMPERATIVE =
  /^(?:(?:hey|ok|okay|please|can you|could you|would you|will you|help me|i need you to|i want you to|go ahead and|let's)\s+)*(?:take\s+(?:a\s+)?screenshot|open|launch|start|close|quit|exit|switch(?:\s+to)?|click|tap|double[- ]?click|right[- ]?click|type|write|fill(?:\s+in)?|enter|search|google|look\s+up|find|screenshot|capture|scroll|drag|drop|minimize|maximize|restore|focus|press|hit|select|copy|paste|cut|save|refresh|reload|navigate|visit|go\s+to|browse|use|move|resize|toggle|turn\s+(?:on|off))\b/i;

const ENGLISH_SCREEN_TASK =
  /(?:\b(?:look\s+at|read|check|describe|tell\s+me\s+what(?:'s| is)?\s+on|what(?:'s| is)\s+on|see)\b.*\b(?:screen|monitor|desktop|window|page)\b|\b(?:on|from)\s+(?:my|the)\s+screen\b)/i;

const CHINESE_CHAT =
  /(?:是什么|什么是|为什么|为何|怎么样|怎么理解|怎么看待|什么意思|解释|定义|原理|区别|英文怎么说|用英语怎么说|翻译|讲个笑话|讲笑话|说个笑话|讲故事|心情不好|难过|焦虑|压力|怎么办|建议|想法|三个标题|几个标题|起个名字|取个名字|写一首|写首诗|写个故事|写段代码|你觉得|你认为|推荐(?:一本|一部|一首|个)|吃什么|去哪玩|你好|您好|早上好|晚上好|晚安|谢谢|在吗|聊聊|聊天|谈谈|举例|举个例子|总结一下|科普|介绍一下)/u;

const ENGLISH_CHAT =
  /\b(?:what|why|how|who|when|where|which|explain|define|definition|meaning\s+of|difference\s+between|tell\s+me\s+a\s+joke|joke|story|translate|brainstorm|ideas?|titles?|advice|feel|feeling|sad|anxious|hello|hi|hey|thanks|thank\s+you|good\s+morning|good\s+night|how\s+are\s+you|recommend)\b/i;

const FOLLOW_UP_ACTIONS = new Set([
  "type",
  "write",
  "input",
  "fill",
  "click",
  "double_click",
  "right_click",
  "press",
  "key",
  "hotkey",
  "shortcut",
  "enter",
  "submit",
  "search",
  "navigate",
  "goto",
  "paste",
  "select",
]);

const CLOSE_GOAL = /(?:关闭|关掉|退出|\bclose\b|\bquit\b|\bexit\b)/i;

const CLOSE_TARGETS = [
  {
    label: "Browser",
    goal: /(?:浏览器|\bbrowser\b|chrome|edge|firefox|safari)/i,
    foreground:
      /(?:浏览器|\bbrowser\b|chrome|msedge|\bedge\b|firefox|safari|opera|brave)/i,
  },
  {
    label: "Notepad",
    goal: /(?:记事本|notepad|textedit)/i,
    foreground: /(?:记事本|notepad|textedit)/i,
  },
  {
    label: "Calculator",
    goal: /(?:计算器|calculator)/i,
    foreground: /(?:计算器|calculator|\bcalc\b)/i,
  },
  {
    label: "File Explorer",
    goal: /(?:文件管理器|资源管理器|\bexplorer\b|\bfinder\b)/i,
    foreground: /(?:文件管理器|资源管理器|\bexplorer\b|\bfinder\b)/i,
  },
  {
    label: "Terminal",
    goal: /(?:终端|命令提示符|terminal|\bcmd\b|powershell)/i,
    foreground:
      /(?:终端|命令提示符|terminal|\bcmd\b|powershell|windowsterminal)/i,
  },
  {
    label: "VS Code",
    goal: /(?:vs\s*code|visual studio code)/i,
    foreground: /(?:vs\s*code|visual studio code|\bcode\.exe\b)/i,
  },
];

function normalizeText(value) {
  return String(value ?? "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/\s+/gu, " ")
    .trim();
}

function stripPunctuation(text) {
  return text
    .replace(/^[\s\p{P}\p{S}]+/gu, "")
    .replace(/[\s\p{P}\p{S}]+$/gu, "")
    .trim();
}

function stripWakePrefix(text) {
  return text.replace(
    /^(?:(?:hey|ok|okay)\s+)?(?:open\s*sky|opensky)[, ]+/i,
    "",
  );
}

function isFillerToken(token) {
  if (!token) return true;
  if (ENGLISH_FILLER_TOKENS.has(token)) return true;
  if (CHINESE_FILLER_CHARS.test(token)) return true;
  if (/^[a-z]$/.test(token)) return true;
  return /^(?:u+m+|u+h+|h+m+|m+|a+h+|o+h+|e+h+|e+r+m?|m+h*m+|h+u+h+)$/.test(
    token,
  );
}

function comparableForEcho(text) {
  return normalizeText(text).replace(/[\p{P}\p{S}\s]+/gu, "");
}

function bigramDice(a, b) {
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const counts = new Map();
  for (let i = 0; i < a.length - 1; i += 1) {
    const gram = a.slice(i, i + 2);
    counts.set(gram, (counts.get(gram) || 0) + 1);
  }
  let common = 0;
  for (let i = 0; i < b.length - 1; i += 1) {
    const gram = b.slice(i, i + 2);
    const count = counts.get(gram) || 0;
    if (count > 0) {
      counts.set(gram, count - 1);
      common += 1;
    }
  }
  return (2 * common) / (a.length - 1 + (b.length - 1));
}

function isStopCommand(text) {
  const raw = normalizeText(text);
  if (!raw) return false;
  let value = stripPunctuation(stripWakePrefix(stripPunctuation(raw)));
  if (!value) return false;
  value = value
    .replace(/^(?:please|pls|plz)\s+/i, "")
    .replace(/\s+(?:please|pls|plz)$/i, "")
    .replace(/\s+/g, " ");
  if (ENGLISH_STOP_PHRASES.has(value)) return true;
  if (
    /^(?:stop|cancel|abort)(?:\s+(?:it|that|this|now|all|everything|the task|the operation))?$/.test(
      value,
    )
  )
    return true;
  if (/^(?:never\s*mind|nevermind|forget\s+it)(?:\s+(?:it|that))?$/.test(value))
    return true;
  const compact = value.replace(/\s+/g, "");
  if (CHINESE_STOP_PHRASES.has(compact)) return true;
  return /^(?:请|快|赶紧|马上)?(?:停|停止|停下|停下来|停一下|停手|停停停|别动|不要动|别动了|别点了|别弄了|别操作了|取消|取消了|取消任务|取消操作|取消吧|算了|算了吧|算了算了|不用了|不要了|急停|暂停)(?:吧|啊|呀|了|一下|停)*$/u.test(
    compact,
  );
}

function isAddressedToAgent(text, context = {}) {
  const normalized = normalizeText(text);
  if (!normalized) return { addressed: false, reason: "noise", confidence: 0 };
  const cleaned = normalized
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return { addressed: false, reason: "noise", confidence: 0 };
  const tokens = cleaned.split(" ");
  if (tokens.every(isFillerToken))
    return { addressed: false, reason: "noise", confidence: 0 };

  const lastSpoken = comparableForEcho(context.lastSpoken);
  const current = comparableForEcho(text);
  if (lastSpoken && current) {
    if (current === lastSpoken && current.length >= 2)
      return { addressed: false, reason: "echo", confidence: 0 };
    if (
      Math.min(lastSpoken.length, current.length) >= 4 &&
      bigramDice(lastSpoken, current) >= 0.82
    )
      return { addressed: false, reason: "echo", confidence: 0 };
  }

  const confidence = current.length <= 1 ? 0.8 : 0.95;
  return { addressed: true, confidence };
}

function matchBuiltInInstant(text) {
  const normalized = stripWakePrefix(
    stripPunctuation(normalizeText(text)),
  ).replace(/\s+/g, " ");
  if (!normalized) return null;
  const step = INSTANT_STEPS.get(normalized);
  return step ? { ...step } : null;
}

function looksLikeTask(text) {
  const normalized = normalizeText(text);
  if (!normalized) return false;
  if (CHINESE_TASK_ACTION.test(normalized)) return true;
  if (
    CHINESE_SCREEN_REFERENCE.test(normalized) &&
    /(?:看|读|念|瞧|找|确认|识别|描述|显示|当前|这个|那个)/u.test(normalized)
  )
    return true;
  if (CHINESE_SCREEN_DEICTIC.test(normalized)) return true;
  if (ENGLISH_TASK_IMPERATIVE.test(normalized)) return true;
  if (ENGLISH_SCREEN_TASK.test(normalized)) return true;
  return false;
}

function classifyIntent(text, context = {}) {
  const raw = String(text ?? "").trim();
  if (!raw)
    return {
      intent: "ignore",
      reason: "noise",
      confidence: 0,
    };

  const addressed = isAddressedToAgent(raw, context);
  if (!addressed.addressed)
    return {
      intent: "ignore",
      reason: addressed.reason,
      confidence: 0,
    };

  if (isStopCommand(raw))
    return {
      intent: "stop",
      reason: "stop-command",
      confidence: 1,
    };

  if (typeof context.matchLocal === "function") {
    try {
      const step = context.matchLocal(raw, context);
      if (step && typeof step.then !== "function" && typeof step === "object")
        return {
          intent: "instant",
          step,
          reason: "matched-local-command",
          confidence: 1,
        };
    } catch {
      // Fall through to the built-in and semantic classifiers.
    }
  }

  const builtInStep = matchBuiltInInstant(raw);
  if (builtInStep)
    return {
      intent: "instant",
      step: builtInStep,
      reason: "built-in-command",
      confidence: 1,
    };

  if (looksLikeTask(raw))
    return {
      intent: "task",
      reason: "desktop-action-or-screen-reference",
      confidence: 0.9,
    };

  if (CHINESE_CHAT.test(raw) || ENGLISH_CHAT.test(raw))
    return {
      intent: "chat",
      reason: "conversational-request",
      confidence: 0.85,
    };

  return {
    intent: "chat",
    reason: "no-desktop-action",
    confidence: 0.55,
  };
}

function actionSignature(step) {
  if (step == null) return null;
  if (typeof step === "string") return step.trim() || null;
  if (typeof step !== "object") return null;
  if (typeof step.signature === "string" && step.signature.trim())
    return step.signature.trim();
  const source =
    step.action && typeof step.action === "object"
      ? { ...step, ...step.action }
      : step;
  const name =
    typeof source.action === "string"
      ? source.action.toLowerCase()
      : typeof source.type === "string"
        ? source.type.toLowerCase()
        : typeof source.name === "string"
          ? source.name.toLowerCase()
          : null;
  if (!name) return null;
  const parts = [name];
  for (const field of [
    "text",
    "target",
    "selector",
    "element",
    "x",
    "y",
    "url",
    "app",
    "key",
    "value",
    "label",
  ]) {
    if (source[field] != null && source[field] !== "")
      parts.push(`${field}:${String(source[field]).trim()}`);
  }
  return parts.join("|");
}

function stepChanged(step) {
  if (!step || typeof step !== "object") return undefined;
  if (typeof step.changed === "boolean") return step.changed;
  if (step.result && typeof step.result.changed === "boolean")
    return step.result.changed;
  return undefined;
}

function detectStuck(history, windowSize = 2) {
  if (!Array.isArray(history) || history.length === 0) return { stuck: false };
  const size =
    Number.isFinite(windowSize) && windowSize >= 1 ? Math.floor(windowSize) : 2;
  if (history.length < size) return { stuck: false };
  const recent = history.slice(-size);
  const signatures = recent.map(actionSignature);
  if (signatures.some((signature) => !signature)) return { stuck: false };
  if (!signatures.every((signature) => signature === signatures[0]))
    return { stuck: false };
  if (!recent.every((step) => stepChanged(step) === false))
    return { stuck: false };
  return {
    stuck: true,
    reason: `Action "${signatures[0]}" repeated ${size} times with no visible change.`,
  };
}

function normalizeForeground(foreground) {
  if (!foreground) return "";
  if (typeof foreground === "string") return normalizeText(foreground);
  if (typeof foreground !== "object") return normalizeText(foreground);
  return normalizeText(
    [
      foreground.process,
      foreground.processName,
      foreground.exe,
      foreground.name,
      foreground.app,
      foreground.application,
      foreground.title,
      foreground.windowTitle,
      foreground.path,
    ]
      .filter(Boolean)
      .join(" "),
  );
}

function actionName(action) {
  if (!action || typeof action !== "object") return "";
  const value = action.action ?? action.type ?? action.name ?? action.kind;
  return typeof value === "string" ? value.toLowerCase() : "";
}

function actionTarget(action) {
  if (!action || typeof action !== "object") return "";
  return normalizeText(
    [
      action.text,
      action.target,
      action.app,
      action.application,
      action.url,
      action.value,
    ]
      .filter(Boolean)
      .join(" "),
  );
}

function isBrowserOpen(action) {
  const name = actionName(action);
  if (!/(?:open|launch|start)/.test(name)) return false;
  return /(?:browser|chrome|edge|firefox|safari|浏览器)/i.test(
    actionTarget(action),
  );
}

function hasFollowUpAction(actions) {
  return actions.some((action) => {
    const name = actionName(action);
    if (FOLLOW_UP_ACTIONS.has(name)) return true;
    if (name === "press") return true;
    return /(?:type|click|enter|search|fill|input|navigate|submit)/.test(name);
  });
}

function goalRequiresBrowserFollowUp(goal) {
  const text = normalizeText(goal);
  if (!text) return false;
  const searchOrNavigation =
    /(?:搜索|搜一下|搜下|搜一搜|帮我搜|查一下|查查|查找|查询|查(?:个|一下|下)?\s*[^。.!?！？]{1,}|百度一下|谷歌一下|去百度|去谷歌|\bsearch\b|\blook\s+up\b|\bgoogle\b|\bnavigate\b|\bvisit\b|\bgo\s+to\b|\bbrowse\s+to\b|打开网页|访问|进入|输入|填写|网址|网站|\btype\b|\bfill\b)/i.test(
      text,
    );
  if (searchOrNavigation) return true;
  const mentionsBrowser =
    /(?:浏览器|\bbrowser\b|chrome|\bedge\b|firefox|safari)/i.test(text);
  if (!mentionsBrowser) return false;
  const openBrowser =
    /(?:打开|开启|启动|open|launch|start)(?:一下)?(?:我的|the|my)?(?:浏览器|browser|chrome|edge|firefox|safari)/i.test(
      text,
    );
  if (!openBrowser) return false;
  const stripped = text
    .replace(
      /^(?:请|帮我|麻烦|能不能|可不可以|可以|please|can\s+you|could\s+you|would\s+you|help\s+me|go\s+ahead\s+and)\s*/u,
      "",
    )
    .replace(/(?:一下|吧|谢谢|please|now)+$/u, "")
    .trim();
  const remainder = stripped
    .replace(
      /(?:打开|开启|启动|open|launch|start)(?:一下)?(?:我的|the|my)?(?:浏览器|browser|chrome|edge|firefox|safari)(?:吧|一下)?/i,
      "",
    )
    .replace(/[\s\p{P}]+/gu, "");
  return remainder.length > 0;
}

function closeTargetStillForeground(goal, foreground) {
  const goalText = normalizeText(goal);
  if (!CLOSE_GOAL.test(goalText)) return null;
  const foregroundText = normalizeForeground(foreground);
  if (!foregroundText) return null;
  for (const target of CLOSE_TARGETS) {
    if (!target.goal.test(goalText)) continue;
    if (target.foreground.test(foregroundText))
      return {
        done: false,
        reason: `${target.label} is still in the foreground; the close goal is not completed yet.`,
      };
    return { done: true, reason: "close-target-not-foreground" };
  }
  const generic =
    /(?:关闭|关掉|退出)\s*(?:一下)?\s*(?:当前|这个|那个)?\s*([\p{L}\p{N}_+-]{2,})/u.exec(
      goalText,
    ) || /(?:close|quit|exit)\s+(?:the\s+)?([a-z0-9_+-]{2,})/i.exec(goalText);
  const word = generic?.[1];
  if (
    word &&
    !/^(?:窗口|应用|软件|程序|window|app|application|program)$/u.test(word) &&
    foregroundText.includes(word)
  )
    return {
      done: false,
      reason: `The target application (${word}) is still in the foreground; the close goal is not completed yet.`,
    };
  return { done: true, reason: "close-target-not-foreground" };
}

function normalizeJudgeResult(value) {
  if (value === false)
    return {
      done: false,
      reason: "Judge reported the step is not done yet.",
    };
  if (value === true)
    return { done: true, reason: "Judge confirmed the step is done." };
  if (value && typeof value === "object") {
    if (value.done === false)
      return {
        done: false,
        reason:
          typeof value.reason === "string" && value.reason
            ? value.reason
            : "Judge reported the step is not done yet.",
      };
    if (value.done === true)
      return {
        done: true,
        reason:
          typeof value.reason === "string" && value.reason
            ? value.reason
            : "Judge confirmed the step is done.",
      };
  }
  return {
    done: true,
    reason: "Judge returned no objection; allowing step to proceed.",
  };
}

function verifyStepDone(params = {}) {
  const {
    goal = "",
    actions = [],
    foreground,
    summary,
    changed,
    judge,
    judgeTimeoutMs,
    timeoutMs,
  } = params;
  const goalText = String(goal ?? "").trim();
  if (!goalText) return { done: true, reason: "No goal to verify." };
  const actionList = Array.isArray(actions) ? actions : [];
  if (actionList.length === 0)
    return {
      done: false,
      reason: "No desktop actions were executed for the goal.",
    };

  if (
    goalRequiresBrowserFollowUp(goalText) &&
    actionList.some(isBrowserOpen) &&
    !hasFollowUpAction(actionList)
  )
    return {
      done: false,
      reason:
        "Browser was opened, but the search/navigation goal is not completed yet.",
    };

  const closeCheck = closeTargetStillForeground(goalText, foreground);
  if (closeCheck && closeCheck.done === false)
    return { done: false, reason: closeCheck.reason };

  const localReason =
    closeCheck?.reason === "close-target-not-foreground"
      ? "Foreground no longer shows the closed application."
      : "Local completion check passed.";

  if (typeof judge !== "function") return { done: true, reason: localReason };

  const payload = {
    goal: goalText,
    actions: actionList,
    foreground,
    summary,
    changed,
  };
  let verdict;
  try {
    verdict = judge(payload);
  } catch {
    return {
      done: true,
      reason: "Judge failed; allowing step to proceed.",
    };
  }
  if (!verdict || typeof verdict.then !== "function")
    return normalizeJudgeResult(verdict);

  const timeout =
    Number.isFinite(judgeTimeoutMs) && judgeTimeoutMs >= 0
      ? judgeTimeoutMs
      : Number.isFinite(timeoutMs) && timeoutMs >= 0
        ? timeoutMs
        : 2000;
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({
        done: true,
        reason: "Judge timed out; allowing step to proceed.",
        timedOut: true,
      });
    }, timeout);
    verdict.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(normalizeJudgeResult(value));
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          done: true,
          reason: "Judge failed; allowing step to proceed.",
        });
      },
    );
  });
}

module.exports = {
  isStopCommand,
  isAddressedToAgent,
  classifyIntent,
  detectStuck,
  verifyStepDone,
};
