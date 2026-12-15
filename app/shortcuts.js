// Each phrase maps to one action. Keep unrecognized clauses intact for the model.
const keys = {
  "new tab": "primary+t",
  "open a new tab": "primary+t",
  "open new tab": "primary+t",
  "next tab": "ctrl+tab",
  "previous tab": "ctrl+shift+tab",
  "last tab": "primary+9",
  "reopen closed tab": "primary+shift+t",
  "reopen the last tab": "primary+shift+t",
  "address bar": "primary+l",
  "select the address bar": "primary+l",
  "focus the address bar": "primary+l",
  "find on page": "primary+f",
  "find on this page": "primary+f",
  "zoom in": "primary+=",
  "zoom out": "primary+-",
  "reset zoom": "primary+0",
  "actual size": "primary+0",
  "page down": "pagedown",
  "page up": "pageup",
  "select all": "primary+a",
  "copy selection": "primary+c",
  "copy the selection": "primary+c",
  "copy selected text": "primary+c",
  "bold the selection": "primary+b",
  "bold selected text": "primary+b",
  "italicize the selection": "primary+i",
  "italicize selected text": "primary+i",
  "underline the selection": "primary+u",
  "underline selected text": "primary+u",
  新标签页: "primary+t",
  新建标签页: "primary+t",
  新分页: "primary+t",
  新分頁: "primary+t",
  关闭标签页: "primary+w",
  關閉標籤頁: "primary+w",
  关闭当前标签页: "primary+w",
  下一个标签页: "ctrl+tab",
  下一個標籤頁: "ctrl+tab",
  上一个标签页: "ctrl+shift+tab",
  上一個標籤頁: "ctrl+shift+tab",
  恢复标签页: "primary+shift+t",
  恢復標籤頁: "primary+shift+t",
  刷新页面: "primary+r",
  重新整理頁面: "primary+r",
  复制: "primary+c",
  複製: "primary+c",
  粘贴: "primary+v",
  貼上: "primary+v",
  全选: "primary+a",
  全選: "primary+a",
  撤销: "primary+z",
  撤銷: "primary+z",
  重做: "primary+shift+z",
  查找: "primary+f",
  保存: "primary+s",
  儲存: "primary+s",
  放大: "primary+=",
  缩小: "primary+-",
  縮小: "primary+-",
};
const navigation = {
  "go back": ["primary+[", "alt+left"],
  "go forward": ["primary+]", "alt+right"],
  "switch apps": ["primary+tab", "alt+tab"],
  "switch windows": ["primary+tab", "alt+tab"],
  "switch window": ["primary+tab", "alt+tab"],
  "close browser": ["primary+q", "alt+f4"],
  "close the browser": ["primary+q", "alt+f4"],
  "close window": ["primary+w", "alt+f4"],
  "close the window": ["primary+w", "alt+f4"],
  "close current window": ["primary+w", "alt+f4"],
  "minimize window": ["primary+m", "meta+down"],
  "minimize the window": ["primary+m", "meta+down"],
  maximize: ["ctrl+meta+f", "meta+up"],
  "maximize window": ["ctrl+meta+f", "meta+up"],
  "maximize the window": ["ctrl+meta+f", "meta+up"],
  fullscreen: ["ctrl+meta+f", "f11"],
  "full screen": ["ctrl+meta+f", "f11"],
  最大化: ["ctrl+meta+f", "meta+up"],
  最大化窗口: ["ctrl+meta+f", "meta+up"],
  最大化視窗: ["ctrl+meta+f", "meta+up"],
  全屏: ["ctrl+meta+f", "f11"],
  全屏显示: ["ctrl+meta+f", "f11"],
  全螢幕: ["ctrl+meta+f", "f11"],
  "scroll to the top": ["primary+up", "ctrl+home"],
  "scroll to the bottom": ["primary+down", "ctrl+end"],
  "start of line": ["primary+left", "home"],
  "end of line": ["primary+right", "end"],
  "select to the start of the line": ["primary+shift+left", "shift+home"],
  "select to the end of the line": ["primary+shift+right", "shift+end"],
  "select previous word": ["alt+shift+left", "ctrl+shift+left"],
  "select next word": ["alt+shift+right", "ctrl+shift+right"],
  后退: ["primary+[", "alt+left"],
  後退: ["primary+[", "alt+left"],
  前进: ["primary+]", "alt+right"],
  前進: ["primary+]", "alt+right"],
  回到顶部: ["primary+up", "ctrl+home"],
  回到頂部: ["primary+up", "ctrl+home"],
  滚到底部: ["primary+down", "ctrl+end"],
  滾到底部: ["primary+down", "ctrl+end"],
  关闭浏览器: ["primary+q", "alt+f4"],
  關閉瀏覽器: ["primary+q", "alt+f4"],
  关掉浏览器: ["primary+q", "alt+f4"],
  關掉瀏覽器: ["primary+q", "alt+f4"],
  关闭当前浏览器: ["primary+q", "alt+f4"],
  關閉當前瀏覽器: ["primary+q", "alt+f4"],
  关闭窗口: ["primary+w", "alt+f4"],
  關閉窗口: ["primary+w", "alt+f4"],
  关闭当前窗口: ["primary+w", "alt+f4"],
  關閉當前窗口: ["primary+w", "alt+f4"],
  关掉窗口: ["primary+w", "alt+f4"],
  關掉窗口: ["primary+w", "alt+f4"],
  关掉当前窗口: ["primary+w", "alt+f4"],
  最小化窗口: ["primary+m", "meta+down"],
  最小化當前窗口: ["primary+m", "meta+down"],
  切换窗口: ["primary+tab", "alt+tab"],
  切換窗口: ["primary+tab", "alt+tab"],
  切换应用: ["primary+tab", "alt+tab"],
  切換應用: ["primary+tab", "alt+tab"],
  切换当前窗口: ["primary+tab", "alt+tab"],
};
const direct = {
  点击: { action: "click" },
  點擊: { action: "click" },
  双击: { action: "double_click" },
  雙擊: { action: "double_click" },
  右键: { action: "right_click" },
  右鍵: { action: "right_click" },
  截图: { action: "copy_region", x: 0, y: 0, w: 1000, h: 1000 },
  截圖: { action: "copy_region", x: 0, y: 0, w: 1000, h: 1000 },
};
const press = (text) => ({ action: "press", text });
function shortcut(text, platform) {
  if (Object.hasOwn(navigation, text))
    return press(navigation[text][platform === "darwin" ? 0 : 1]);
  if (Object.hasOwn(keys, text)) return press(keys[text]);
  if (Object.hasOwn(direct, text)) return { ...direct[text] };
  const relative =
    /^(?:go|switch) to (?:the )?((?:next|previous|last) tab)$/.exec(text);
  if (relative) return press(keys[relative[1]]);
  const tab = /^(?:go to |switch to )?tab ([1-9])$/.exec(text);
  if (tab) return press("primary+" + tab[1]);
  const arrow = /^press (?:the )?(left|right|up|down) arrow(?: key)?$/.exec(
    text,
  );
  if (arrow) return press(arrow[1]);
  const scroll =
    /^scroll (up|down)(?: (a (?:little(?: bit)?|bit)(?: more)?|more|again|\d+))?$/.exec(
      text,
    );
  if (scroll) {
    const [, direction, amount] = scroll;
    const dy = amount?.startsWith("a ")
      ? 200
      : !amount || amount === "more" || amount === "again"
        ? 600
        : Number(amount);
    return { action: "scroll", dy: direction === "up" ? -dy : dy };
  }
  if (/^(?:right|double)[ -]click$/.test(text))
    return {
      action: text.startsWith("right") ? "right_click" : "double_click",
    };
  if (/^(?:take a |copy a )?screenshot$/.test(text))
    return { action: "copy_region", x: 0, y: 0, w: 1000, h: 1000 };
}
module.exports = { shortcut };
