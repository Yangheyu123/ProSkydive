const actionVerbPattern =
  /打开|开启|点击|点按|点一下|双击|右键|搜索|搜一下|查找|输入|键入|粘贴|关闭|关掉|滚动|按下|按键|聚焦|最大化|最小化|导航|访问|\b(?:open|click|double[- ]?click|right[- ]?click|tap|press|search|type|close|scroll|navigate|focus|maximize|minimize)\b/gi;

const connectorPattern =
  /然后|接着|之后|随后|并且|同时|再(?:去|把|点|打开|输入|搜|关|滚|按|切换)|先把|先打开|先点击|先搜索|\b(?:and then|then|after that|and)\b/i;

const passiveActions = new Set([
  "label",
  "box",
  "line",
  "list_windows",
  "wait",
  "copy_region",
  "record",
]);

function isActionRequest(text) {
  if (typeof text !== "string" || !text.trim()) return false;
  actionVerbPattern.lastIndex = 0;
  return actionVerbPattern.test(text);
}

function isMultiStepRequest(text) {
  if (typeof text !== "string" || !text.trim()) return false;
  return connectorPattern.test(text);
}

function isSingleStepAction(steps) {
  if (!Array.isArray(steps) || steps.length !== 1) return false;
  const step = steps[0];
  return Boolean(
    step && typeof step.action === "string" && !passiveActions.has(step.action),
  );
}

module.exports = {
  isActionRequest,
  isMultiStepRequest,
  isSingleStepAction,
};
