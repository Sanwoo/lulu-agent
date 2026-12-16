<div align="center">
  <img src="assets/brand/lulu-app-icon.png" width="96" alt="Lulu 图标" />
  <h1>Lulu</h1>
  <p><strong>简体中文</strong></p>
  <p><strong>让手机成为有表情、会对话、能做事的桌面伙伴。</strong></p>
  <p>iOS / Android · 63 种表情 · 实时语音 · 本机 Agent · 智能家居</p>
  <p><a href="#快速上手">快速上手</a> · <a href="#使用场景">使用场景</a> · <a href="#架构与源码">架构与源码</a> · <a href="#文档导航">文档导航</a></p>
</div>

Lulu 是运行在手机上的个人 AI Agent（智能体）。平时，它以暖米色圆眼和动态表情陪在桌面；说一声 **「Hey LULU」或「嘿露露」**，就能开启实时对话。你也可以输入任务，让它查资料、读写文件、运行命令，或操作已连接的家居设备。

Agent 与任务运行时在手机本机运行，手机直接连接模型、语音和家居服务；模型推理与实时语音需要对应的云端服务账号。

## 它能做什么

| 能力 | 你可以怎样使用 |
| --- | --- |
| 👀 **有表情的桌面伙伴** | 63 种声明式表情，覆盖待机、聆听、思考、说话与情绪；眨眼、眼神和微动作随状态变化。 |
| 🎙️ **唤醒与实时对话** | 前台待机时本地识别「Hey LULU / 嘿露露」，接入豆包 Seeduplex 全双工、MOSS-Live 或 OpenAI Realtime；语音可以发起 Agent 任务并查询进度。 |
| 🧠 **选择自己的模型** | 13 个品牌预设：OpenAI / ChatGPT、DeepSeek、Qwen / 百炼、火山方舟、硅基流动、OpenRouter、腾讯混元、百度千帆、Kimi、MiniMax、小米 MiMo、智谱 / Z.AI，以及自定义兼容 API；按服务商选择 API Key 或订阅授权。 |
| 🛠️ **在手机上完成任务** | Agent 读写工作区文件、运行 Shell、提问并等待你的回答；任务页查看过程、产物、终端输出与历史会话。官方 OpenAI 通道支持联网搜索和可点击来源。 |
| 🐧 **手机内的 Linux 环境** | 内嵌 Alpine Linux，Android 通过 PRoot、iOS 通过 iSH 执行命令；按需安装 Git、Python、Node.js、pnpm 等工具。 |
| 🏠 **一个家居控制空间** | 接入米家直连与 Home Assistant，按房间聚合设备，以多尺寸卡片控制灯光、开关等能力；没有设备也能体验离线演示。 |
| 🎲 **多手机桌游** | 内置「谁是卧底」主持人，支持 4–12 人在本机按住看词，或扫码把词面分发到各自手机；含发言计时、投票结算与暂停。 |
| 📷 **手机本地视觉** | 使用手机摄像头为视觉插件提供本地人脸追踪与头像捕获；画面和头像留在手机内。 |
| 🌗 **适应日常使用** | 管理空间支持浅色 / 深色主题、横屏管理布局和简体中文 / English；模型与语音凭证保存在系统安全存储。 |

## 快速上手

### 1. 准备环境

从源码构建需要：

| 环境 | 要求 |
| --- | --- |
| JavaScript | Node.js **24.9+**，pnpm **10.33.2**（仓库固定版本） |
| Rust | **stable**（仓库使用 edition 2024），以及目标平台的 Rust 编译目标 |
| iOS | macOS、Xcode 和 CocoaPods。真机还需要已安装的开发签名和 provisioning profile（描述文件）。 |
| Android | Android SDK / NDK、JDK 17，以及模拟器或开启 USB 调试的 Android 手机 |
| Linux 环境构建 | macOS 上安装 `meson`、`ninja`、`llvm`、`lld`、`libarchive`；详见 [Linux Shell 构建说明](docs/HANDBOOK.md#linux-shell) |

Android 与 iOS 共用 Expo 58.1.1、React Native 0.88.1、React 19.3.1 的源码与依赖；iOS 发布构建的部署目标是 16.4，Android 的 `minSdk` 是 24、`targetSdk` 是 36。首次原生构建会下载语音唤醒模型和 Linux guest 依赖。

### 2. 克隆与安装

```sh
git clone https://github.com/GrinZero/lulu.git
cd lulu
pnpm install --frozen-lockfile
pnpm build
```

平台工具链与签名配置写在根目录 `.env`。模型账号与实时语音凭证在应用内连接。完整变量清单见[移动端环境变量](apps/mobile/README.md#环境变量)。

用 `adb devices` 查看 Android 设备序列号，用 `xcrun simctl list devices` 查看 iOS 模拟器标识。

```sh
pnpm dev:android:emulator
pnpm dev:android:device "<ADB_SERIAL>"
pnpm dev:ios:simulator --simulator "<SIMULATOR_UDID>"
```

在 iPhone 真机上运行时，先安装签名证书与描述文件，再在 `.env` 指定开发团队。

```dotenv
IOS_DEVELOPMENT_TEAM=TEAMID
```

用 `xcrun devicectl list devices` 查看设备标识，然后构建并安装。

```sh
pnpm dev:ios:device "<IPHONE_UDID>"
```

四个入口按目标分开：`dev:ios:simulator`、`dev:ios:device`、`dev:android:emulator`、`dev:android:device`。模拟器入口自动选择唯一已启动的目标；真机入口把设备标识作为参数。Android 需要 Metro 时追加 `--variant debug`。更多构建命令见[移动端说明](apps/mobile/README.md)。

两端模拟器与真机的测试命令、自动化范围、清场步骤和发布前手动清单见[设备测试](docs/HANDBOOK.md#设备测试)。

<details>
<summary>也可以复制给 AI，让它帮你配置开发环境</summary>

```text
请帮我从源码构建并在真机运行 Lulu。
仓库：https://github.com/GrinZero/lulu

请先阅读 README.md、AGENTS.md 和 apps/mobile/README.md，使用 pnpm。
检查 Node.js、Rust、目标平台工具链与已连接手机，准备 .env 中的构建配置，
然后安装依赖、构建，并按 README 的真机命令安装运行。
如果缺少 iPhone 签名或需要我完成账号登录，请告诉我具体需要填写或操作的位置。
```

</details>

### 3. 连接账号，开始使用

1. **选择模型**：从主页底部 Dock 左侧的连接设置进入管理空间，在「模型」选择服务商与接入渠道，填写 API Key 或完成 OAuth（账号授权），再选择模型。
2. **发起任务**：回到主页打开文字对话，输入一个任务；在「任务」查看执行过程、终端输出和结果，继续追问或停止任务。
3. **开启语音**：在「语音」保存实时语音凭证并开启麦克风权限。有语音 Key 且麦克风已授权时，前台待机会自动聆听「Hey LULU / 嘿露露」，听到提示音后开始说话；待机不提供手动开启 LIVE 的入口，可在「语音」页试听音色。回复后继续聆听，静默 12 秒返回待机。
4. **连接家居**：在「家居」绑定米家或 Home Assistant；首次体验可选择「离线演示」。连接方式见 [家居连接说明](apps/mobile/README.md#家居连接)。
实时语音首次安装默认使用豆包；在「语音」空间可切换豆包、MOSS-Live 或 OpenAI Realtime，并分别保存各家的 API Key、服务端点与音色。根目录 `.env` 的 `VOICE_PROVIDER` 只决定首次安装的默认值，应用内保存过的选择优先。文字任务模型与实时语音服务分别配置。

## 使用场景

连接对应服务或设备后，可以直接输入或说出这些请求：

| 场景 | 示例 |
| --- | --- |
| 联网查资料 | 「查一下这个开源项目的用途和最近进展，附上来源链接。」使用官方 OpenAI 通道的搜索能力。 |
| 整理文件 | 「读取工作区里的笔记，整理成一份 Markdown 摘要，保存为 summary.md。」 |
| 运行代码 | 「用 Python 统计这份 CSV 每列的缺失值，把结果写成报告；缺少 Python 就先安装。」 |
| 控制灯光 | 「找到书房台灯，打开并把亮度调到一半。」 |
| 语音委派任务 | 「帮我整理工作区里的文件。」之后继续问「刚才的任务做完了吗？」 |

### 模型接入

| 服务商 | 应用内提供的接入方式 |
| --- | --- |
| OpenAI / ChatGPT | 官方 API Key、ChatGPT 订阅 OAuth |
| DeepSeek | 官方 API Key |
| Qwen / 阿里云百炼 | Token Plan（国内 / 个人国际）、百炼按量 API |
| 火山方舟 / 豆包 | 普通按量、Coding Plan、Agent Plan |
| 硅基流动 / OpenRouter | 聚合 API Key |
| 腾讯混元 / 百度千帆 | OpenAI 兼容接口 |
| Kimi | Kimi Code 会员 Key / OAuth、Moonshot 国内 / 国际 API |
| MiniMax | 国内站 / 国际站 API Key |
| 小米 MiMo | 按量 API、国内 / 新加坡 / 欧洲 Token Plan Key |
| 智谱 / Z.AI | 国内 / 国际标准 API、Coding Plan Key |
| 自定义兼容 API | 配置兼容端点、API Key 与模型 ID |

已连接服务商的模型列表可从账号接口刷新；服务目录见 [`llm-catalog.ts`](packages/lulu-runtime/src/agent/llm-catalog.ts)，注册与认证实现见 [`llm-registry.ts`](packages/lulu-runtime/src/agent/llm-registry.ts)。

### 文件与终端

任务文件与 Shell 共享 `/workspace`。内嵌镜像提供 Alpine / BusyBox 基础命令，需要其他工具时，可以让 Agent 安装，也可以让它执行：

```sh
apk add git python3 nodejs npm ripgrep
npm install -g pnpm
```

软件包和工作区文件保留在应用私有目录，重启后继续使用。`bash` 工具实际执行 `/bin/sh -c`；需要 Bash 专用语法时先安装 Bash。操作方法与平台实现见 [Linux Shell 说明](docs/HANDBOOK.md#linux-shell)。Android ARM64 已完成真机运行验证；iOS 已完成设备目标构建，iPhone 上的运行与包安装待验证，详见[系统手册](docs/HANDBOOK.md#linux-shell)。

## 架构与源码

Expo 与 React Native 使用 Hermes 运行横屏界面。应用自有的 Rust 宿主运行 QuickJS 入口，由它承载进入业务域的命令边界，并连接音频、摄像头、IMU、凭据、SQLite、文件和 Linux guest。`ui` 只依赖 `shared` 契约；`business/application.ts` 是组合根。

```mermaid
flowchart TD
    UI[React Native / Hermes] --> Runtime[应用自有 Rust / QuickJS]
    Runtime --> Agent[Pi Agent Loop]
    Runtime --> Voice[本地唤醒 / 实时语音]
    Runtime --> Home[家居网关]
    Agent --> Models[模型服务 / 官方 OpenAI 搜索]
    Agent --> Tools[文件 / Linux Shell / 家居工具]
    Voice --> Realtime[豆包 / MOSS-Live / OpenAI Realtime]
    Voice --> Agent
    Home --> Devices[米家 / Home Assistant / 离线演示]
```

| 模块 | 职责 |
| --- | --- |
| [`apps/mobile/ui`](apps/mobile/ui) | React Native 横屏界面、表情渲染、舞台适配器与 UI 侧宿主客户端。 |
| [`apps/mobile/quickjs-host`](apps/mobile/quickjs-host) | QuickJS 入口、命令会话、领域控制器与原生端口适配器。 |
| [`apps/mobile/shared`](apps/mobile/shared) | 稳定协议、插件公开契约、偏好与共享纯函数。 |
| [`apps/mobile/business`](apps/mobile/business) | Agent、家居、调度、语音、记忆、GitHub、能力、提示词与插件业务域。 |
| [`apps/mobile/host`](apps/mobile/host) | 应用自有 Rust 宿主与平台能力 Expo 原生模块。 |
| [`packages/lulu-runtime`](packages/lulu-runtime/src/index.ts) | Agent 执行器、模型服务接入、会话与任务存储、语音协议、表情运行时及观测。 |
| [`packages/node-compat`](packages/node-compat/README.md) | 把 Pi 所需的 Node API 接到 QuickJS / Rust 宿主。 |
| [`packages/home-devices`](packages/home-devices/src/index.ts) | 设备实体聚合、能力映射和卡片布局偏好。 |
| [`packages/home-assistant`](packages/home-assistant/src/core/gateway.ts) | Home Assistant、米家 MIoT 与演示数据的传输、设备发现及控制。 |
| [`packages/contracts`](packages/contracts/src/index.ts) | 跨模块共享的数据契约与协议类型。 |

任务、会话和家居配置保存在手机本机。凭证由 iOS Keychain 和 Android Keystore 管理。模块与调用关系见[架构图](docs/arch/index.html)。

## 开发与文档

在上述构建环境中运行：

```sh
pnpm typecheck
pnpm test
pnpm build
```

移动端通过 Expo 配置声明原生工程，通过本地模块接入平台能力。平台构建与验证命令见[移动端说明](apps/mobile/README.md)。

### 文档导航

| 想了解什么 | 从这里开始 |
| --- | --- |
| 原生构建、真机运行与验证命令 | [移动端说明](apps/mobile/README.md) |
| 文档导航 | [文档索引](docs/README.md) |
| 模块关系与源码调用路径 | [架构图](docs/arch/index.html) |
| 界面布局、主题与交互规则 | [移动端设计规范](apps/mobile/DESIGN.md) |
| Linux 环境、包管理与源码构建 | [系统手册](docs/HANDBOOK.md#linux-shell) |
| 米家与 Home Assistant 接入 | [手机内家居连接](apps/mobile/README.md#家居连接) |
| 中英界面与语音语言 | [系统手册](docs/HANDBOOK.md#语音与双语) |
| 表情系统与视觉规范 | [系统手册](docs/HANDBOOK.md#表情与外观) |
| 尚待完成的功能与真机验证 | [todo.md](todo.md) |
