# Lulu 系统手册

当前实现以代码为准。本文件记录跨模块约定、运行边界、设计规则和验证入口。

## 手机运行时

应用由 Expo／React Native 横屏界面、Rust 宿主持有的 QuickJS 和 Pi 1.8.0 业务组成。手机直接连接模型、实时语音、米家或用户配置的 Home Assistant，应用持有登录流程、凭据和执行状态。

| 模块 | 职责与入口 |
| --- | --- |
| App 与客户端 | 横屏界面、页面状态与用户操作，见 [`App.tsx`](../apps/mobile/ui/App.tsx) 和 [`entry.ts`](../apps/mobile/quickjs-host/entry.ts) |
| MobileRuntime | 组合任务、存储、家居、语音与插件运行时，见 [`application.ts`](../apps/mobile/business/application.ts) |
| Pi 会话 | 模型与工具轮次、消息队列、压缩及 JSONL 会话 |
| SQLite | 任务快照与执行观测等本机数据，见 [`sqlite.ts`](../packages/lulu-runtime/src/storage/sqlite.ts) |
| NodeCompat | QuickJS 所需的 Node API 子集、文件与 SQLite 桥接、codemode 宿主，见 [兼容包说明](../packages/node-compat/README.md) |
| CredentialVault | iOS Keychain／Android Keystore 凭据存储，见 [`credentials_apple.rs`](../apps/mobile/host/src/platform/credentials_apple.rs) 与 [`credentials_android.rs`](../apps/mobile/host/src/platform/credentials_android.rs) |
| Linux Shell | Android PRoot／iOS iSH 的 Alpine 执行环境 |

Agent 的 `/workspace` 与 `/home/agent` 映射到应用私有文件空间。Pi JSONL 保存消息、工具结果和压缩检查点；SQLite 保存任务状态与观测。凭据目录与 Agent 文件命名空间分离。跨会话个人事实的写入、纠正、遗忘与检索由产品层另行接通，见 [todo.md](../todo.md)。

构建、开发真机安装和定向验证命令统一在 [移动端说明](../apps/mobile/README.md)。

## Pi 运行时

`createAgentSession()` 创建执行会话；`PiTaskRunner` 保留为单任务深模块，负责 trace 根、模块组合、成功/失败投影和任务释放回执。每类运行状态只有一个 owner：

| 模块 | 拥有的状态与行为 |
| --- | --- |
| `PiRunLifecycle` | `task.state` / `runtimeExited` 唯一写入方；停止/关闭、deadline、startup、extension shutdown、shell drain、settings flush |
| `PiToolActivityLedger` | tool 预算、tool span、失败证据、`recovered`、执行与产物快照 |
| `PiTurnSession` | `SessionManager`、工具与 extension 装配、Pi 事件、system prompt、step 与 prompt 完成状态；返回语义化回合结果 |

取消、超时、工具失败和关闭阶段的真实 stage、code 与原因沿调用链保留；不同失败不会被改写成“超时”或“未知错误”。未确认退出固定为 `unknown` / `runtimeExited: false`，后续结算不能把它提升为已确认。

资源按 Pi 规则从 `/home/agent` 与 `/workspace/.pi` 加载：settings、`AGENTS.md` / `SYSTEM.md`、`skills/*/SKILL.md`、`prompts/*.md`、`extensions/` 和 `mcp.json`。项目资源放 `/workspace/.pi/`，个人资源放 `/home/agent/`。自定义工具覆盖提问、家居和手机即时能力。

MCP 首次授权在聊天中发送 `/mcp login <服务名>`，App 用系统浏览器打开授权页，浏览器回跳 `lulu://oauth/callback` 后由 `installNativeOAuthCallbackAdapter` 送回宿主。移动端没有 loopback 回调，未固定客户端时使用 DCR 登记 deep link。登录期间 App 进入后台，避免等待回跳的前台轮次被中止。

`packages/node-compat/src/build/pi-coding-bundler.ts` 在 bundle 期用 9 条规则裁剪 Pi：替换终端 UI、YAML、semver、图片处理和语法高亮等桌面实现；只放行 headless 白名单入口；清理桌面 `PATH`。图片处理 stub 按上游契约返回 `{ok:false, message}`，让模型得到 `Image omitted`，而不是让工具执行失败。

验证入口：

```sh
pnpm --filter @lulu/runtime test
pnpm --filter @lulu/node-compat test lulu-ecosystem
pnpm --filter @lulu/mobile test:business
```

## Linux Shell

Android ARM64 通过独立 PRoot 进程执行 Alpine Linux；iOS ARM64 通过静态链接的 iSH 内核执行同一 Alpine `/bin/sh`。Pi Agent 的 `bash` 工具使用此通路，任务详情显示最近 16 KiB 输出，任务回执保留合计最多 8 KiB 的 stdout/stderr 尾部。

命令从 `/workspace` 开始，文件工具与 Shell 访问同一工作区；guest 的 `/root`、`/tmp`、系统目录和软件包数据库与宿主 `/home/agent` 分离。镜像为 Alpine 3.21.3 aarch64 minirootfs，只含 BusyBox，软件通过工具安装：

```sh
apk add git python3 nodejs npm ripgrep
npm install -g pnpm
```

`local_auto` 自动允许工作区内命令；`apk`、全局 `npm/pnpm` 和工作区外路径变更请求确认。软件包写入私有 guest，关闭应用和升级后保留。工具名 `bash` 实际执行 `/bin/sh -c`，需要 Bash 语法时先安装 Bash。

单命令默认期限五分钟，移动端任务总期限十分钟。取消后继续读取已写入管道的输出，进程回收完成才发终态；回收未确认时保留 `unknown` 和 `runtimeExited: false`。

模块边界：

- `node-compat-rs::ShellRunner` 只暴露命令、工作目录、环境覆盖、期限、取消令牌、输出接收端和退出结果；JNI、Objective-C、PRoot 与 iSH 由 App 原生宿主负责。
- `shell.drain` 消费带序号的输出队列；`wait` 在同一把锁下取剩余尾块再释放槽位。每个管道读取器先拼齐 UTF-8 字符。
- Android 每命令启动新的 PRoot；guest 状态文件保留根命令退出码，`SIGQUIT` 清理全部 tracee，再等待 PRoot 回收与双流排空。
- iOS 的 PID 1 绑定常驻线程回收孤儿；每命令用唯一 `fs_context` 归属标记，fork 继承，`setsid` 和重新认父不改变归属。
- iOS `/workspace` 使用 `realfs` 挂载，系统 rootfs 使用 fakefs。文件桥逐组件解释 guest 软链接及 Android `.l2s.*` 链，工作区外链接由文件工具拒绝。

构建：

```sh
pnpm install --frozen-lockfile
pnpm --filter @lulu/runtime build
pnpm --filter @lulu/mobile prepare:ios
pnpm --filter @lulu/mobile prepare:android
pnpm --filter @lulu/mobile typecheck
pnpm --filter @lulu/mobile build:runtime
pnpm dev:ios:device "<IPHONE_UDID>"
pnpm dev:android:device "<ADB_SERIAL>"
```

工具链为 pnpm、Rust、Xcode、Android SDK/NDK 和 Homebrew `meson ninja llvm lld libarchive`；环境变量在仓库 `.env`。依赖版本与摘要见 `apps/mobile/host/native/linux/sources.lock.json`，二进制和 rootfs 只进入 `~/Library/Caches/lulu-linux/`。Android 两个可执行 ELF 均检查 16 KiB `PT_LOAD` 对齐；iOS 按 SDK 选择 iSH 库切片。

验证入口：

```sh
pnpm --filter @lulu/node-compat test:rust
pnpm --filter @lulu/node-compat test
pnpm --filter @lulu/runtime test
pnpm --filter @lulu/mobile test:host
pnpm --filter @lulu/mobile test:business
pnpm --filter @lulu/mobile test:plugins
```

2026-11-09 魅族 20 Pro（Android 14，ARM64）实测通过：默认环境、文件工具与 guest 双向读写、UTF-8 双流、50,000 字节管道输出、退出码 7、取消保留 SIGTERM、超时 `status=124` 与后续命令、外部链接拒绝、`local_auto` 安装 Git 2.47.3 / Node v22.23.4 / pnpm 12.18.0 / ripgrep 14.1.1，以及 `force-stop` 后 guest 持久化。Rust 测试 8 项、运行时 85 项、集成 26 项通过。iOS 设备与模拟器 arm64 均完成构建和 `.app` 打包，真机安装与运行尚未执行，见 [todo.md](../todo.md)。

第三方组件保留各自许可证。iSH 的 GPLv3 与 `LICENSE.IOS`、PRoot 版权声明与 GPLv2、talloc LGPLv3 与 Codex Apache-2.0 文本保存在 `apps/mobile/host/native/linux/licenses/`，并随 APK 的 `assets/licenses/linux-shell/`、iOS `.app/ThirdPartyLicenses/LinuxShell/` 分发。

## 家居

家居页面、文字 Agent 与语音工具共用同一套设备能力和命令转换。连接入口见 [移动端说明](../apps/mobile/README.md#家居连接)。

| 模块 | 职责 |
| --- | --- |
| [`home-assistant`](../packages/home-assistant/src/index.ts) | 米家／HA／演示数据传输、规格映射、服务执行和回读 |
| [`home-devices`](../packages/home-devices/src/index.ts) | 聚合同一物理设备，生成卡片、能力、房间环境和布局模型 |
| [`HomeRuntime`](../apps/mobile/business/home/runtime.ts) | 连接、轮询、命令状态、设备当前值与布局持久化 |
| [`HomeSpace`](../apps/mobile/ui/management/home/HomeSpace.tsx) | 房间、设备卡片、详情与布局手势 |

UI 通过 `entityId/domain/service/parameterKey` 组织命令；MIoT 的 did／siid／piid／aiid 由传输层处理。能力按设备实际属性和动作组装：

| 能力 | 用途 | 保留信息 |
| --- | --- | --- |
| `toggle` | 电源、摇头等布尔控制 | 当前值与开／关命令 |
| `range` | 温度、亮度、角度 | 单位、最小值、最大值与步长 |
| `choice` | 档位、模式、风类 | 原始枚举值、标签与当前选项 |
| `action` | 清扫、回充等操作 | 动作标识与输入参数 |
| `metric` | 电量、温湿度、剩余时间 | 来源、单位及只读值 |

卡片支持 `1x1`、`2x1`、`1x2`、`2x2`，列数按画布可用宽度计算；房间编辑支持拖动排序与边缘缩放，布局由 [`layout-store.ts`](../packages/home-devices/src/layout-store.ts) 保存。读取失败、零值、关闭与缺字段分别呈现；分辨率、播放状态、周期进度必须来自实际来源，不能从在线或电源状态推导。

2026-11-10 魅族 20 Pro 横屏调研记录了真实能力：风扇 4 档风速、3 种模式、摇头及角度；空调温度／模式／风速；台灯亮度／色温及 11 项模式选择器。型号对应的范围、枚举和动作参数从当前规格读取。

## 语音与双语

应用支持 `zh-CN` 与 `en-US`。默认跟随系统语言；「设置」页可覆盖并保存到本机，其他系统语言映射到简体中文。

- 界面与 QuickJS 客户端从 `src/i18n` 读取最终语言，按绑定求值翻译。状态、错误与 Toast 保存稳定消息标识和参数，展示时翻译；模型 ID、用户输入和服务端原始数据不作为词条。
- 本地词条使用 i18next core 27.0.1；FormatJS 补齐 QuickJS 缺少的 `Intl.Locale` 与 `Intl.PluralRules`，只加载中英复数数据。日期和数字明确传入最终界面语言。
- 米家原生登录弹层接收应用语言；网页内容由米家提供。
- 文字 Agent 与 Realtime 共用语言规则：新会话默认界面语言；明确要求或另一语言的完整问题切换；短回应沿用最近回复语言。Realtime 在完整回复的 `text_done` 边界识别正文语言，仅在变化时通过 `session.update` 更新提示，保留音色和工具配置。
- 音色保留 `zh_female_vv_jupiter_bigtts`。英文专用音色尚未在当前账号验证，见 [todo.md](../todo.md)。

双语版本使 `bundle.js` 增加 539,068 B（36.4%），`bundle.lucul` 增加 804,361 B（16.3%）；增量来自词条、polyfill、i18next 和接入代码。

## 表情与外观

Lulu 的头部是一颗会歪头的哑光小黑球：哑光金属环、深色玻璃面和两只竖向圆角眼，没有嘴。所有情绪由眼型、眼睑、视线、头部姿态和环光承担。完整配方在 [`face-recipes.ts`](../apps/mobile/ui/face/face-recipes.ts)，材质与布局规则在 [`DESIGN.md`](../apps/mobile/DESIGN.md)。

| 几何项 | 值 |
| --- | --- |
| 逻辑坐标系 | `620 × 340` |
| 头部圆心 / 外径 | `(310, 170)` / `160` |
| 玻璃面半径 | `146`（环宽 14） |
| 眼睛锚点 / 尺寸 | `(244, 172)`、`(376, 172)` / `60 × 92`，间距 132 |
| 超椭圆指数 | `2.9`；柔边 `softness 0.06`、4 层、`bodyCoverage 0.985` |
| 视线 / 转头 | `x ±22`、`y ±14`；头部 `±7`，眼睛额外 `±15` |
| 符号槽位 | `ur`（`r 196, −44°`）、`r`（`r 196, −26°`） |

头部按固定左上光向绘制：金属环对角线渐变、左上 2px 外沿倒角、5px 环光、玻璃径向渐变、左上内沿暗边与受光、右下 1.6px 内沿倒角。眼睛与贴眼符号在玻璃面裁切内绘制，外侧符号跟随头部姿态。

表情配方只允许五个正交通道：材质色 `tint`、眼型与眼睑 `eyes`、视线与眨眼、头部姿态 `tilt/nod/turn`、环光与符号 `ring/glyphs`，另加 `ambient` 与 `breath`。v1 的 `mouth`、`brow`、`eyelid`、`scale`、`ambientOpacity`、`allowsBreath` 被插件校验器显式拒绝。63 个表情 key 与顺序保持不变。

已接受的实现取舍：

- 8×8 缩放手柄使用 `RADIUS.marker = 2`，与旧值差 1px，正常缩放下不可见。
- `RADIUS.pill(999)` 依赖渲染器把圆角夹到短边一半；换渲染器或做截图对比前重新确认。
- 眼体叠层只保证中心覆盖度，低亮度表情边缘相对更硬；等比淡出需要离屏组透明度，当前风格已接受。
- 眼体是 `eye-core` / `eye-edge` 两色叠层，没有三段渐变；新增高光层需要完整绘制层设计。

## 导航与性能

可复现的「导航提交阶段」测量口径、命令与每次运行报告见 [性能测量记录](perf/README.md)；测量代码在 `apps/mobile/ui/perf-probe.ts`，Android 运行 `pnpm measure:android "<ADB_SERIAL>"` 会在 `docs/perf/` 生成机型、系统、时间、统计表与原始日志。

历史记录（iPhone 16e／iOS 26.3 单次引擎提交）：

| 路径 | 修改前 | 修改后 |
| --- | ---: | ---: |
| 首次进入管理空间 | 265.6ms | 25.9ms |
| 进入语音页 | 990.6ms | 5.2ms |
| 再次进入管理空间 | — | 16.6ms |
| 返回桌宠首页 | — | 2.5ms |
| 家居详情返回设备列表 | — | 6.7ms |

主要修正：KWS 模型加载（`PreparedWake::load`）通过 `tokio::task::spawn_blocking` 移出引擎线程，并用请求代次取消旧请求；iOS 退出页面时先同步停止播放器、录音引擎和 observer，再把 `AVAudioSession` 的停用与 category/mode 恢复放到后台线程，下次启动时 join。音频设备创建（`finish_wake → start_device → platform::Audio::start`）仍在引擎线程同步执行。

管理空间页面首次访问时创建，之后用 `display: none` 隐藏保留输入与滚动位置，代价是已访问页面继续占用内存。返回入口：Android 系统返回键由 `ManagementShell` 监听，先经 `nestedBackRef` 分发到当前子页返回上一级，否则调用 `onBack` 回桌面首页；iOS 通过 `return-face` 按钮及各页返回回调返回；默认桌面首页（无插件舞台）不拦截返回，交给系统处理，插件舞台激活时由 `PluginStageShell` 处理返回。`RobotFace` 在 `!manage && face` 时挂载，由 `useFaceMotion` 提供的 `motion`（前台且未开启减少动态效果）控制呼吸、动画计时和 Canvas 绘制。

## 设备测试

四类目标不能互相替代：模拟器负责高频界面与逻辑回归，真机负责硬件、权限、签名、性能、后台和厂商差异。

| 目标 | 构建 | 自动化 |
| --- | --- | --- |
| iOS Simulator | `pnpm dev:ios:simulator --simulator "<SIM_UDID>"` | `apps/mobile/acceptance/ios` XCUITest |
| iOS 真机 | `.env` 的 `IOS_DEVELOPMENT_TEAM` + `pnpm dev:ios:device "<DEVICE_UDID>"` | 手动清单 |
| Android Emulator | arm64 AVD + `pnpm dev:android:emulator` | Maestro `apps/mobile/acceptance/android/smoke.yaml` |
| Android 真机 | `pnpm dev:android:device "<ADB_SERIAL>"` | Maestro smoke + 手动清单 |

JS／契约快速门禁：先 `pnpm --filter './packages/*' -r --if-present build`，再跑 `pnpm typecheck` 以及 `test:face`、`test:plugins`、`test:ui`、`test:business`。干净 checkout 没有 workspace 包的 `dist`，直接 typecheck 会解析失败。

iOS XCUITest 覆盖首页输入/错误/后台恢复、七空间、任务/插件子页、舞台和紧凑布局；工程当前 `CODE_SIGNING_ALLOWED=NO`，只作为模拟器验收。`testCompact*` 要求宽度 `< 600pt`，在 iPhone SE + Display Zoom（568×320）上跑。任务子页用例依赖安装包内已有任务历史，跑之前不要清空 app data。

Android Maestro 覆盖启动、管理空间、七空间入口和每页首屏标志。App 内 Linux guest 只支持 arm64，不要用 x86_64 镜像替代；Maestro 需要已安装与设备 ABI 匹配的 `com.lulu.app`。

真机发布前至少检查：横屏冷启动与首页；七个管理空间逐页进入返回；主题、语言切换并重启保持；模型凭据与失败回执；语音权限、待机/聆听/说话/打断；任务停止、失败原因、终端输出与产物；定时规则、勿扰与通知；插件启停、依赖和详情；家居控制、离线演示与摄像头；后台/锁屏/通知恢复。iOS 额外检查签名、Keychain、权限拒绝与 iSH；Android 额外检查升级安装、Keystore、权限、通知与精确闹钟、PRoot 和厂商 ROM。

测试截图与临时证据保存在仓库外；可复现的性能测量报告与合并日志例外，保存在 `docs/perf/` 并随文档入库。

## CI/CD

当前流水线不配置发布签名、不构建商店签名包，也不上传 TestFlight / Play；产生的是未签名验证产物。

- `.github/workflows/quality.yml`（分支 push、PR、手动）：Node/JS 契约全量测试；桌面 Rust host 与 node-compat 测试；iOS 目标的 Rust `cargo check` + Swift/ObjC 语法检查；Android 目标的 Rust `cargo check` + Java 桥接源码编译。Android SDK/NDK、sherpa-onnx 与依赖缓存由 Actions 自动准备。
- `.github/workflows/build.yml`（`master` push、`v*` tag、手动）：
  - Android：以 `LULU_ANDROID_UNSIGNED=1` 生成未签名 Release APK（不进入 APK 签名配置），上传为 `android-unsigned` artifact。
  - iOS：没有开发团队/描述文件时在 arm64 `macos-latest` 构建并上传 Simulator `.app` zip（`ios-simulator` artifact），同 runner 内新建临时 iPhone Simulator 安装并运行 `LooiAcceptance` 的干净容器/语音端点往返冒烟用例。
  - `v*` tag：两个构建 job 成功后创建 GitHub Release，附未签名 APK、Simulator zip 与 `SHA256SUMS`。
- 不自动化的部分：签名发布包、TestFlight/Play 上传、Android arm64 Maestro smoke、真机与性能测量仍需本地人工执行；拿到签名凭据后再在 release 流程中加入签名导出与商店分发。CI 不读取 `.env` 或任何真实模型/语音/观测密钥。

## 决策与约束

- CI 在远端运行 JS/Rust/平台编译门禁与未签名构建产物发布；本地已按同样顺序验证 iOS/Android 构建与 iOS 冒烟用例。Android 设备冒烟、性能测量和带签名发布仍是有意保留的手工步骤。
- Linux 桌面凭据存储需要 Secret Service 与默认集合；当前开发机没有该环境，只保留 `--ignored` 用例，不伪造结果。
- 仓库内文档与 podspec 指向 `https://github.com/GrinZero/lulu`；实际改名是账号侧动作。
- Android AAB 用 `LULU_ANDROID_SIGNING_PROPERTIES` 注入 keystore 属性，`targetSdk 36`、仅 `arm64-v8a`。仓库不含上传密钥，临时测试密钥不能用于商店。
- 旧版 Super LOOI 与 Lulu 安装身份不同（iOS `com.superlooi.app` → `com.sanwoolee.lulu`；Android `com.superlooi.app` → `com.lulu.app`），沙盒互不可读，旧会话、米家凭据与通知不迁移。没有旧版产物和可验证导出格式前，不实现推测性导入。

## 当前计划

仍在推进的方案、状态和下一步见 [计划目录](plans/README.md)；功能缺口与真机验收见 [todo.md](../todo.md)；当前长任务的步骤与完成状态见 [progress.md](../progress.md)。架构与源码调用路径见 [架构图](arch/index.html)。
