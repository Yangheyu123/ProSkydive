<p align="center">
  <img src="assets/icon.png" width="96" alt="ProSkydive 图标">
</p>

<h1 align="center">ProSkydive</h1>

<p align="center">
  <strong>用语音或文字直接操控桌面 —— 面向中文用户的 Opensky 深度定制增强版</strong>
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT 协议" src="https://img.shields.io/badge/license-MIT-1767d6"></a>
  <img alt="Node.js >= 22.13" src="https://img.shields.io/badge/Node.js-%3E%3D%2022.13%20%C2%B7%20%E6%8E%A8%E8%8D%9024-339933?logo=node.js&amp;logoColor=white">
  <img alt="简体中文" src="https://img.shields.io/badge/%E7%95%8C%E9%9D%A2-%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-e4392f">
  <img alt="macOS / Windows / Linux" src="https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-555">
</p>

<p align="center">
  <a href="#全国产双脑全双工架构">双脑架构</a> ·
  <a href="#核心升级">核心升级</a> ·
  <a href="#环境要求">环境要求</a> ·
  <a href="#从源码快速启动">快速启动</a> ·
  <a href="#阿里云百炼一键接入">百炼接入</a> ·
  <a href="#本地-whisper-语音输入配置">Whisper 配置</a> ·
  <a href="#常用中文零-token-指令速查表">中文指令</a> ·
  <a href="#开源协议与致谢">开源协议</a>
</p>

---

**ProSkydive** 是基于开源项目 [saadkamal/opensky](https://github.com/saadkamal/opensky)（MIT 协议）深度定制增强的桌面智能体。它可以听懂你的中文语音或文字指令，替你打开应用、点击按钮、滚动页面、输入文字，并在多个窗口之间协同完成操作。

上游 Opensky 已经证明了“用公开模型 API 也能做出响应迅速的桌面副驾驶”。ProSkydive 在此基础上，围绕**全国产双脑全双工架构、中文体验、阿里云百炼生态、本地零 Token 快路径和端到端响应速度**做了系统级重写与增强，让中文用户真正可以开箱即用。

## 全国产双脑全双工架构（对标 Gemini 4 Live / OpenAI Skydive）

ProSkydive 把「实时语音对话与意图理解」和「看屏规划与桌面执行」拆成两个专职大脑，全部由阿里云百炼模型驱动，全链路国内直连：

| 角色 | 百炼模型 | 核心能力 |
| --- | --- | --- |
| **全双工快脑** | `qwen3.8-omni-flash-realtime` | 实时听声、深度意图理解；原生 **24kHz 语音流直出**，低延迟边听边说；内置**语义 VAD**（`semantic_vad`），按语义自然判断说话起止与打断 |
| **专用 GUI 执行脑** | `gui-plus`（自动兼容降级 `qwen3-vl-plus`） | 纯 AI 直接看高清屏幕，自主规划并执行多步桌面操作；**零固定流程硬编码**，不依赖预设脚本或固定步骤 |

协同流程：

1. 全双工快脑持续接收麦克风音频与屏幕上下文，实时理解自然语言请求，决定何时调用桌面工具；
2. 需要操作桌面时，交由专用 GUI 执行脑查看最新高清画面，自主规划下一步点击、输入、滚动等动作；
3. 执行结果与最新画面回传快脑，由快脑用原生语音继续对话或确认结果，全程支持自然打断。

**无缝对比体验**：在 **Settings → Connection** 中可一键切换：

- **阿里云百炼双脑全双工（国内直连推荐）**：`qwen3.8-omni-flash-realtime` 快脑 + `gui-plus` / `qwen3-vl-plus` 专用 GUI 执行脑；
- **Google Gemini 4 Live**：`gemini-4-live`，便于与上游及国际主流实时模型横向对比。

## 核心升级

| 升级方向 | ProSkydive 的做法 | 带来的体验 |
| --- | --- | --- |
| **全简体中文界面与本土化** | 界面文案、托盘菜单、引导流程、状态提示与错误信息全面简体中文化 | 无需适应英文界面，中文指令与中文回复自然衔接 |
| **全国产双脑全双工架构** | 全双工快脑 `qwen3.8-omni-flash-realtime` 负责实时听声、意图理解与原生 24kHz 语音流；专用 GUI 执行脑 `gui-plus`（兼容降级 `qwen3-vl-plus`）负责看高清屏自主规划多步操作 | 对标 Gemini 4 Live / OpenAI Skydive，国内直连低延迟，设置页可一键切换 Gemini 4 Live 对比 |
| **阿里云百炼生态开箱即用** | 自动读取本机 `bailian` CLI 凭据；默认接入双脑全双工模型；另集成 **CosyVoice 实时流式 TTS** | 已有百炼 CLI 登录态即可零配置使用；原生实时语音回复，亦可选 CosyVoice 播报 |
| **中文零 Token 本地快路径 + 常驻 OCR** | 常见中文单步指令本地直接执行；OCR Worker 常驻复用 | 高频操作 0 Token、秒级响应；文字定位延迟显著降低 |
| **P0 级 Token 与速度优化** | Gemini Live 空闲停帧、OpenRouter 取消 1000ms 人为节流、Realtime 旧图清理、自适应截图压缩与缩略图差分、Qwen3 推理字段兼容清洗 | 更少 Token、更低延迟、更稳定的百炼视觉模型兼容性 |

### 1. 全简体中文桌面界面与本土化体验

- **桌面界面全面简体中文**：首次引导、连接与权限设置、语音设置、托盘菜单、工作状态、错误提示均已中文化，降低上手门槛。
- **中文交互链路优化**：默认语言可设为简体中文；支持中文口语化前后缀剥离，例如“麻烦帮我打开计算器可以吗”会被识别为“打开计算器”。
- **中文短语与快捷指令扩充**：内置简体与繁体中文常用短语，覆盖应用/目录打开、滚屏、标签页、导航、编辑快捷键与鼠标操作。
- **中文语音输入友好**：配合本地 Whisper 可识别中文语音，转录后的中文指令优先走本地零 Token 快路径。

### 2. 阿里云百炼生态开箱即用

#### 2.1 自动衔接本机 `bailian` CLI 凭据

ProSkydive 会自动读取 `~/.bailian/config.json`，兼容 `api_key`、`apiKey`、`profiles.default.api_key`、`default.apiKey` 等常见字段，并自动识别 `cn-beijing`（北京）或 `ap-southeast-1`（新加坡）区域。

当应用尚未配置任何模型连接、但检测到本机 `bailian` CLI 已登录时，会自动完成以下初始化：

- 连接阿里云百炼 OpenAI 兼容接口（北京：`https://dashscope.aliyuncs.com/compatible-mode/v1`；新加坡：`https://dashscope-intl.aliyuncs.com/compatible-mode/v1`）；
- 默认启用全双工快脑 **`qwen3.8-omni-flash-realtime`**（实时听声、深度意图理解、原生 24kHz 语音流直出与语义 VAD）；
- 专用 GUI 执行脑默认使用 **`gui-plus`**，不可用时自动兼容降级 **`qwen3-vl-plus`**（看高清屏幕自主规划多步桌面操作）；
- 界面语言设为简体中文；
- 如需非原生实时语音播报，仍可启用 **CosyVoice 实时流式 TTS**（`cosyvoice-v3-flash` + 默认音色 `longanyang`）。

> 如需关闭自动衔接、完全手动配置，可在启动前设置环境变量 `OPENSKY_SKIP_BAILIAN_AUTO=1`。

#### 2.2 百炼全双工快脑与专用 GUI 执行脑

- **全双工快脑 `qwen3.8-omni-flash-realtime`**：通过百炼 Realtime WebSocket 接入，实时听声并理解意图，原生输出 **24kHz 语音流**；默认启用 `semantic_vad` 语义 VAD，按语义自然判断说话起止与打断。
- **专用 GUI 执行脑 `gui-plus`（兼容降级 `qwen3-vl-plus`）**：纯 AI 直接看高清屏幕，自主规划并执行多步桌面操作，零固定流程硬编码；当 `gui-plus` 不可用时自动降级到 `qwen3-vl-plus`。
- 支持 **`qwen3-vl-plus`** 等支持图像理解与工具调用的百炼视觉模型（旧版 `qwen-vl-max` 已不可用），复用同一套桌面操作工具链（打开应用、点击、输入、滚动、截图、标注等）。
- 针对 Qwen3 系列模型返回的 `reasoning_content` 等推理字段做了**兼容清洗**：在工具调用续轮前自动剔除，避免污染对话历史或触发接口报错。
- 对接口错误响应做友好提示与详情截断，便于定位鉴权、额度与限流问题。

#### 2.3 阿里云百炼 CosyVoice 实时流式 TTS

- **模型**：`cosyvoice-v3-flash`（默认，速度最快、成本最低）与 `cosyvoice-v3-plus`（更高音质）。
- **实时流式合成**：通过 WebSocket 接入百炼 CosyVoice 流式接口，默认音色 `longanyang`，输出 **24kHz PCM**。
- **AudioWorklet 零解码直出**：PCM 字节流直接送入 AudioWorklet 播放队列，不经过额外的音频容器解码，降低首字延迟与播放抖动。
- **按句切分流式播报**：回答生成过程中按中文标点/句长切分文本，边生成边合成边播放；自动清洗 Markdown、代码块、链接等不适合朗读的内容。
- **Esc 瞬时打断**：播放期间按 `Esc` 或发送新指令可立即中断当前播报并取消合成任务，带极短淡出避免爆音。
- **半双工防回声门控**：播放期间自动门控麦克风，播放结束后保留约 420ms 防回声保护窗口，避免 TTS 声音被麦克风再次拾取造成自激。
- **凭据读取优先级**：环境变量 `DASHSCOPE_API_KEY` > 系统密钥库中加密保存的 Key > `~/.bailian/config.json`。

### 3. 中文零 Token 本地快路径 + 常驻 OCR 提速

#### 3.1 中文零 Token 本地快路径

常见的单步中文指令无需请求任何模型、不消耗 Token，直接在本机执行：

- **口语化前后缀剥离**：自动去除“帮我 / 请 / 麻烦 / 我想 / 我要 / 能不能 / 可不可以”等前缀，以及“一下 / 吧 / 吗 / 呢 / 谢谢 / 可以吗 / 好吗”等后缀。
- **精确匹配、不做危险模糊推断**：只对内置短语做精确归一化匹配，不把长句片段误判为操作。
- **本地执行、零网络延迟**：匹配成功后直接下发桌面动作，不截图、不调用视觉模型。

#### 3.2 常驻 OCR Worker 提速

- 需要读取屏幕文字来定位控件（如“指向某某按钮”）时，OCR Worker 改为**常驻复用池**，避免每次定位都重新启动 Worker、重新加载 WASM 与识别模型。
- 空闲超过 120 秒后自动回收 Worker，兼顾内存占用与响应速度。
- 单次 OCR 读取默认 700ms 超时并支持取消，异常时自动重建 Worker，不阻塞后续请求。
- 同步做了提示词去重与校验复用：自定义指令为空时不再拼接空提示；本地视觉模型元数据校验每次会话只执行一次；对话历史窗口收敛为最近 3 轮，减少重复 Token。

### 4. P0 级极致 Token 与响应速度优化

| 优化项 | 具体改进 |
| --- | --- |
| **Gemini Live 空闲停帧** | 无进行中的任务或播报时暂停持续截屏上传，仅在重新说话或开始播报时恢复；打断时复用已有 WebSocket 并通过 `response.cancel` 取消，不再重建连接 |
| **OpenRouter 取消 1000ms 人为节流** | 按需取帧与工具调用后的追帧不再等待固定帧间隔，直接发送最新画面，显著缩短“说完到动作”的等待 |
| **Realtime 旧图自动清理** | 跟踪会话中的图片消息项，在每轮 `response.done` 后删除历史截图、只保留最新一张，持续降低上下文 Token |
| **自适应截图压缩** | 默认最长边压缩到 1200px、JPEG 质量 0.68；可通过 `OPENSKY_FRAME_MAX_DIM` 与 `OPENSKY_FRAME_QUALITY` 调整 |
| **32×18 缩略图差分跳过静止帧** | 截屏后先计算 32×18 缩略图的平均像素差，低于阈值时判定画面未变化，直接复用上一帧缓存，跳过 JPEG 编码与上传 |
| **百炼 Qwen3 推理字段兼容清洗** | 自动剥离 `reasoning_content` 等推理字段，工具续轮与历史记录只保留标准消息结构 |
| **错误信息可诊断** | 对 401 / 402 / 429 给出明确中文提示；其他错误保留服务端错误详情摘要，便于快速排查 |

## 环境要求

- **Node.js**：`>= 22.13.0`，强烈推荐使用 **Node.js 24**。
- **包管理器**：npm（随 Node.js 安装）。
- **操作系统**：Windows 10/11 x64、macOS、Linux x64。
- **系统权限**：
  - macOS：辅助功能（Accessibility）、屏幕录制（Screen Recording）、麦克风权限；
  - Windows：无法操控以管理员身份提权运行的窗口；
  - Linux：需要可用的桌面输入与截屏工具（如 X11 下的 `xdotool`，Hyprland 需参考 `docs/linux.md`）。
- **可选组件**：
  - 阿里云百炼 CLI（用于零配置读取凭据）；
  - 本地 Whisper 服务（用于本地语音识别，音频不出本机）；
  - 其他上游支持的模型连接（Gemini Live、OpenAI Realtime、OpenRouter、Ollama、OpenAI 兼容接口等）。

> 使用百炼视觉模型或 CosyVoice 语音播报需要网络连接；屏幕截图、文本指令与转录结果会发送至所选模型服务，请勿在包含敏感信息的窗口中无人值守运行。

## 从源码快速启动

```sh
git clone https://github.com/Yangheyu123/ProSkydive.git
cd ProSkydive
npm ci
npm start
```

首次启动后：

1. 若本机已登录 `bailian` CLI，ProSkydive 会自动完成百炼双脑全双工（快脑 + 专用 GUI 执行脑）初始化；
2. 按引导检查系统权限并授权麦克风；
3. 选择“开始聆听”或“仅使用文字”；
4. 按 <kbd>Ctrl</kbd> + <kbd>Space</kbd> 唤起控制条（可在设置中修改快捷键）。

### 常用脚本

| 命令 | 作用 |
| --- | --- |
| `npm start` | 启动 ProSkydive 桌面应用 |
| `npm run check` | 检查代码格式并运行离线测试 |
| `npm run smoke` | 使用合成屏幕数据启动隔离的图形冒烟测试 |
| `npm run pack` | 为当前系统构建并检查未打包应用目录 |
| `npm run dist` | 构建当前平台的安装包与压缩包 |
| `npm run audit:deps` | 检查依赖漏洞并校验注册表签名（需要联网） |
| `npm run test:local -- ollama` | 在示例截图上测试本地视觉模型 |

## 阿里云百炼一键接入

ProSkydive 支持三种方式接入百炼，按推荐程度从高到低排列：

### 方式一：复用本机 `bailian` CLI 凭据（推荐，零配置）

1. 在本机安装并登录阿里云百炼 CLI，确保已生成 `~/.bailian/config.json`；
2. 直接启动 ProSkydive。检测到 CLI 凭据且尚未配置其他模型连接时，会自动启用：
   - 全双工快脑：`qwen3.8-omni-flash-realtime`；
   - 专用 GUI 执行脑：`gui-plus`（不可用时自动降级 `qwen3-vl-plus`）；
   - 服务区域：读取 CLI 配置中的 `cn-beijing` 或 `ap-southeast-1`，默认北京；
   - 语音回复：由快脑原生 24kHz 语音流直出；可选启用 `cosyvoice-v3-flash` + `longanyang` 音色流式播报；
   - 界面语言：简体中文。
3. 如需关闭自动衔接，启动前设置 `OPENSKY_SKIP_BAILIAN_AUTO=1`。

> 仅支持读取 `~/.bailian/config.json` 中的本机 CLI 凭据，不会上传或修改该文件。

### 方式二：环境变量配置

macOS / Linux：

```sh
export DASHSCOPE_API_KEY="你的百炼 API Key"
export OPENSKY_CUSTOM_BASE_URL="https://dashscope.aliyuncs.com/compatible-mode/v1"
export OPENSKY_TTS_MODEL="cosyvoice-v3-flash"
export OPENSKY_TTS_VOICE="longanyang"
export OPENSKY_TTS_REGION="cn-beijing"
npm start
```

Windows PowerShell：

```powershell
$env:DASHSCOPE_API_KEY = "你的百炼 API Key"
$env:OPENSKY_CUSTOM_BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1"
$env:OPENSKY_TTS_MODEL = "cosyvoice-v3-flash"
$env:OPENSKY_TTS_VOICE = "longanyang"
$env:OPENSKY_TTS_REGION = "cn-beijing"
npm start
```

常用环境变量一览：

| 环境变量 | 说明 | 默认值 |
| --- | --- | --- |
| `DASHSCOPE_API_KEY` | 百炼 API Key，优先级最高，同时用于视觉与 TTS | 无 |
| `OPENSKY_CUSTOM_BASE_URL` | OpenAI 兼容接口地址 | 无 |
| `OPENSKY_CUSTOM_API_KEY` | 自定义 OpenAI 兼容接口的 Key（与 `OPENSKY_CUSTOM_BASE_URL` 匹配时生效） | 无 |
| `OPENSKY_TTS_MODEL` | CosyVoice 模型 | `cosyvoice-v3-flash` |
| `OPENSKY_TTS_VOICE` | 音色 ID | `longanyang` |
| `OPENSKY_TTS_REGION` | 百炼区域：`cn-beijing` / `ap-southeast-1` | `cn-beijing` |
| `OPENSKY_TTS_WORKSPACE_ID` | 百炼业务空间 ID（可选，留空使用公共端点） | 空 |
| `OPENSKY_TTS_ENDPOINT` | 自定义 `wss://` TTS 端点（可选） | 按区域自动选择 |
| `OPENSKY_FRAME_MAX_DIM` | 截图压缩后的最长边像素 | `1200` |
| `OPENSKY_FRAME_QUALITY` | 截图 JPEG 质量，支持 `0–1` 或 `1–100` | `0.68` |
| `OPENSKY_SKIP_BAILIAN_AUTO` | 设为 `1` 跳过启动时的百炼 CLI 自动衔接 | 未设置 |

### 方式三：在 Settings 中手动配置

#### 百炼双脑全双工

1. 打开 **Settings → Connection**；
2. 服务提供商选择 **阿里云百炼 · Qwen-Omni 全双工实时音视频（推荐）**；
3. 快脑模型选择 `qwen3.8-omni-flash-realtime`（默认）；
4. 填写 API Key（若已通过 CLI 或环境变量提供，可留空由应用自动读取），保存即可；
5. GUI 执行脑自动使用 `gui-plus`，不可用时兼容降级 `qwen3-vl-plus`。

> 如需与 Google Gemini 4 Live 横向对比，在 **Settings → Connection** 中将服务提供商切换为 **Gemini Live · Google AI Studio**，模型选择 `gemini-4-live` 并填写 Google AI Studio 密钥即可。

#### CosyVoice 语音播报

1. 打开 **Settings → Speech**；
2. 勾选 **Speak assistant replies (Bailian CosyVoice)**；
3. 选择模型：`cosyvoice-v3-flash`（最快、成本最低）或 `cosyvoice-v3-plus`（更高音质）；
4. 按需填写音色 ID（默认 `longanyang`）、区域（北京 / 新加坡）、业务空间 ID（可选）；
5. 填写 **Bailian API Key**（会使用系统密钥库加密保存；若已设置 `DASHSCOPE_API_KEY`，则优先使用环境变量）；
6. 可勾选“生成时流式播报”，点击 **Test voice** 试听效果；
7. 保存后，播放期间麦克风会自动门控防回声，按 `Esc` 可瞬时打断播报。

TTS 默认参数：

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| 模型 | `cosyvoice-v3-flash` | 可选 `cosyvoice-v3-plus` |
| 音色 | `longanyang` | 可在设置中修改 |
| 区域 | `cn-beijing` | 可选 `ap-southeast-1` |
| 音频格式 | `pcm` | 24kHz 单声道 16-bit PCM |
| 流式输出 | 开启 | 按句切分边生成边合成 |
| 音量 / 语速 | `50` / `1.0` | 语速范围 0.5–2.0 |
| 防回声保护 | `420ms` | 播放结束后继续门控麦克风 |

## 本地 Whisper 语音输入配置

本地 Whisper 负责把麦克风语音转写为文字，**音频全程留在本机**。中文语音转录后可优先命中本地零 Token 指令；未命中的复杂请求再携带截图交给视觉模型。

### 1. 启动本地 Whisper 服务

可使用上游推荐的 [MonstarX Studio](https://github.com/saadkamal/monstarx-studio) 配套 Whisper 服务（需要 Node.js 22.18+ 或 24、CMake、C++ 工具链、curl、tar；macOS 验证较充分，Windows / Linux 构建为实验性）：

```sh
git clone https://github.com/saadkamal/monstarx-studio.git
cd monstarx-studio
npm run setup:opensky -- whisper
npm run opensky -- whisper
```

- 首次安装会编译 `whisper.cpp` 并下载多语言 `base` 模型（约 148 MB）；
- 如需更高识别率，可在启动前执行 `npm run setup:opensky -- whisper --small` 使用 `small` 模型（约 488 MB）；
- 保持服务终端运行，默认监听 `127.0.0.1:8178`。

### 2. 在 ProSkydive 中启用

1. 打开 **Settings → Connection**；
2. 选择 **Ollama**、**MonstarX Studio**、**Vercel AI Gateway** 或 **OpenAI-compatible API**（百炼视觉模型也通过此方式工作）；
3. 若使用 ChatGPT 订阅连接，请打开 **Use local Whisper for voice**；
4. 点击 **Refresh**，确认出现 **Whisper ready**；
5. 在 **Language** 中选择简体中文（`zh`）或 **Automatic** 自动识别语言；
6. 允许麦克风权限，开始聆听并尝试说“向下滚动”或“打开计算器”。

> 若 Whisper 离线，仍可继续使用文字输入；重启 Whisper 服务后点击 **Refresh** 即可恢复。

### 3. 本地服务端口

| 服务 | 默认地址 | 端口覆盖环境变量 |
| --- | --- | --- |
| Whisper | `127.0.0.1:8178` | `OPENSKY_WHISPER_PORT` |
| Ollama | `127.0.0.1:11434` | `OPENSKY_OLLAMA_PORT` |
| MonstarX Studio | `127.0.0.1:8080` | `OPENSKY_STUDIO_PORT` |
| MiniCPM | `127.0.0.1:9060` | `OPENSKY_MINICPM_PORT` |

## 常用中文零 Token 指令速查表

以下中文指令均在本地直接执行，**不消耗 Token、不调用视觉模型**。支持在指令前后添加常见礼貌用语，例如“请帮我打开计算器可以吗”“麻烦把页面复制一下谢谢”。

### 打开应用与目录

| 指令 | 动作 |
| --- | --- |
| `打开计算器` | 打开系统计算器 |
| `打开浏览器` | 打开默认浏览器 |
| `打开记事本` | 打开记事本 / 文本编辑 |
| `打开文件` | 打开文件管理器 |
| `打开下载` | 打开下载目录 |
| `打开设置` | 打开系统设置 |
| `打开图片` | 打开图片目录 |
| `打开音乐` | 打开音乐应用 |

### 滚动页面

| 指令 | 动作 |
| --- | --- |
| `向下滚动` · `往下滚动` · `往下滚` · `下滑` | 在鼠标指针处向下滚动（默认 600） |
| `向上滚动` · `往上滚动` · `往上滚` · `上滑` | 在鼠标指针处向上滚动（默认 600） |

> 英文指令 `scroll down 400`、`scroll up a bit` 等同样可用；本地滚动后 15 秒内说 `a little more` 可继续小幅滚动。

### 标签页与导航

| 指令 | 动作 |
| --- | --- |
| `新标签页` · `新建标签页` · `新分页` | 打开新标签页 |
| `关闭标签页` · `关闭当前标签页` | 关闭当前标签页 |
| `下一个标签页` / `上一个标签页` | 切换到下一个 / 上一个标签页 |
| `恢复标签页` | 恢复最近关闭的标签页 |
| `刷新页面` | 刷新当前页面 |
| `后退` / `前进` | 浏览器历史后退 / 前进 |
| `回到顶部` / `滚到底部` | 跳转到页面顶部 / 底部 |

### 编辑与快捷键

| 指令 | 动作 |
| --- | --- |
| `复制` / `粘贴` | 复制 / 粘贴 |
| `全选` | 全选当前内容 |
| `撤销` / `重做` | 撤销 / 重做 |
| `查找` / `保存` | 页内查找 / 保存 |
| `放大` / `缩小` | 放大 / 缩小 |

### 鼠标与截图

| 指令 | 动作 |
| --- | --- |
| `点击` / `双击` / `右键` | 在鼠标当前位置单击 / 双击 / 右键 |
| `截图` | 截取当前屏幕并复制到剪贴板 |

> 以上短语同时兼容对应繁体写法。复杂多步任务（例如“把刚才的截图整理成文档并保存”）会自动交给视觉模型规划执行；英文的 `type 文本`、`label 文本`、`press primary+a`、`record 3` 等本地指令也仍然可用。

## 与上游 Opensky 的关系

ProSkydive 基于 [saadkamal/opensky](https://github.com/saadkamal/opensky)（MIT 协议）深度定制增强，保留其桌面控制架构、多模型连接能力与本地优先设计，并针对中文用户与阿里云百炼生态补齐了**全国产双脑全双工架构**、界面本地化、流式语音播报、中文零 Token 快路径与端到端性能优化。

- 上游仓库：<https://github.com/saadkamal/opensky>
- ProSkydive 仓库：<https://github.com/Yangheyu123/ProSkydive>
- 上游文档：`docs/commands.md`、`docs/local.md`、`docs/latency.md`、`SECURITY.md`

## 安全与隐私提示

- 使用百炼双脑全双工时，屏幕截图、文本指令与麦克风音频会发送至对应百炼服务；使用 CosyVoice 时，待播报文本会发送至百炼语音合成服务。
- 保存的 API Key 通过系统密钥库加密存储；若系统密钥库不可用（如 Linux 仅提供明文后端），请改用环境变量。
- 不要将 API Key 写入自定义指令、脚本或提交到版本库。
- 自动化操作可能误点或误输入，请在测试时关闭私人窗口并全程留意屏幕；按 `Esc` 或控制条上的“停止”可结束会话。

## 开源协议与致谢

ProSkydive 以 [MIT 协议](LICENSE) 开源。感谢 [Saad Kamal](https://github.com/saadkamal) 与 Opensky 贡献者打造了优秀的开源项目 [saadkamal/opensky](https://github.com/saadkamal/opensky)，本项目的大量基础架构与设计来源于此。

第三方工具、模型与云服务（包括阿里云百炼、Whisper、Ollama 等）受各自的服务条款与许可约束。

Copyright 2026 Saad Kamal and Opensky contributors.

ProSkydive modifications copyright 2026 ProSkydive contributors.
