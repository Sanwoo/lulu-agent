# Lulu 移动端

Expo 原生工程和 React Native 界面都从 `apps/mobile` 构建。Hermes 处理横屏界面，应用进程中的 Rust 线程独占 QuickJS，执行 Pi、工具、插件和调度。两套 JavaScript bundle 与 Linux guest 随安装包交付。

## 目录与依赖方向

```text
apps/mobile/
  ui/            横屏界面、表情与舞台；依赖 shared 契约与纯领域包
  shared/        UI、QuickJS 与 business 共用的协议和纯函数
  quickjs-host/  QuickJS 入口、命令会话、域控制器与原生端口
  business/      agent / home / schedule / voice / plugins 等业务域
  host/          App 自有的 Rust 宿主与 Expo 原生模块
  expo-plugins/  Expo config plugins
```

```text
ui ────────┐
           ├──> shared
quickjs-host ─┘
     │
     └──────> business
```

`ui` 不导入 business 实现；界面通过 `shared/protocol`、`@lulu/home-devices` 的纯函数和 Expo 原生模块访问宿主。`quickjs-host` 是应用进入 business 的唯一入口；agent/home/schedule/plugins 由 `business/application.ts` 组装，voice 与 home 的原生端口和状态投影由 `quickjs-host/controllers` 组装。插件内核位于 `business/plugins/core`，具体内置插件位于 `business/plugins/builtin`，两者不反向依赖。原生配置只通过 `app.json` 和 `expo-plugins` 修改，不直接编辑 prebuild 产物。

## 本机构建

使用 Node.js 24.9 以上和仓库固定的 pnpm 10.33.2。首次运行准备脚本会下载平台原生依赖、语音唤醒模型和 Alpine guest。构建前确认 `cargo` 在 PATH；Homebrew 安装的 rustup 是 keg-only，可能需要把 `/opt/homebrew/opt/rustup/bin` 加入 PATH。

构建入口按目标分成四个：`pnpm dev:ios:simulator`、`pnpm dev:ios:device`、`pnpm dev:android:emulator`、`pnpm dev:android:device`。目标由命令名决定，设备标识直接作为参数。

```sh
pnpm install --frozen-lockfile
pnpm --filter './packages/*' -r --if-present build
pnpm typecheck
pnpm --filter @lulu/mobile test:host
```

| 平台 | 配套依赖 | 本地工具 |
| --- | --- | --- |
| iOS | Expo 58.1.1、RN 0.88.1、React 19.3.1，部署目标 16.4 | Xcode、CocoaPods、Rust 的 Apple 目标 |
| Android | Expo 58.1.1、RN 0.88.1、React 19.3.1，64 位原生库以 16 KB 对齐 | JDK 17、Android SDK、NDK 28.2.13676358、Rust 的 Android 目标 |

两端共用根工作区锁。业务与 React Native 源码共用。

## 环境变量

`.env` 只承载构建工具链和开发期调试开关；模型、语音与家居凭据都在应用内保存。

| 变量 | 用途 |
| --- | --- |
| `ANDROID_HOME`、`ANDROID_NDK_HOME`、`JAVA_HOME` | Android 构建工具链 |
| `IOS_DEVELOPMENT_TEAM` | iPhone 真机签名团队；模拟器构建不需要 |
| `LULU_BUNDLE_CODEX` | 设为 `1` 时把 Codex CLI 打进安装包；默认不带，插件首次启用时按锁定版本下载 |
| `LULU_ANDROID_UNSIGNED` | 仅用于无签名 CI 构建；设为 `1` 时 Release APK 不配置签名（产物不可安装），本地默认仍自动使用调试签名 |
| `VOICE_PROVIDER` | 首次安装的默认实时语音服务商（`doubao` / `moss` / `openai`），应用内选择优先 |
| `LULU_DEBUG_TELEMETRY` | 设为 `1` 时，**仅**本地开发包会带上 Langfuse 凭据 |
| `LANGFUSE_BASE_URL`、`LANGFUSE_PUBLIC_KEY`、`LANGFUSE_SECRET_KEY` | 本地 Langfuse 观测后端；仅 `pnpm dev:ios:simulator`、Android 的 `--variant debug` 和 `pnpm build:runtime --dev` 会读取，其余构建一律替换为空串 |

`LULU_DEBUG_TELEMETRY` 不会影响发布构建：`pnpm build`、`--variant release`、真机安装与 `build:runtime` 不带 `--dev` 时，Langfuse 三个变量都会被打包成空串，业务运行时退回本地观测。本地 Langfuse 可用 `docker compose -f docker-compose.langfuse.yml up -d` 启动。

## 语音服务端点

三家语音服务默认连各自官方地址（`DEFAULT_VOICE_ENDPOINTS`）。要做本地联调或接自建网关，在「语音空间 → 服务端点」里按服务商单独填 `ws://` / `wss://` 地址，留空即恢复官方端点：

```sh
# 例：本地 Hugging Face speech-to-speech，说的是 OpenAI Realtime 协议
# 默认 STT 是 Parakeet TDT，只认欧洲语言；说中文必须换 Whisper
speech-to-speech serve --stt whisper-mlx --stt_model_name large-v3 --language zh
# 然后在语音空间选 OpenAI，端点填 ws://127.0.0.1:8765/v1/realtime，API Key 随便填一个非空值
```

覆盖地址与 API Key 一起存 Vault，按服务商分桶；切换服务商不会把上一家的地址带过去。明文 `ws://` 只放行本机回环与私有网段（`127.0.0.1`、`localhost`、`::1`、`10/8`、`172.16/12`、`192.168/16`、`169.254/16`），公网地址仍必须用 `wss://`。

## iOS

```sh
pnpm dev:ios:simulator --simulator "<SIMULATOR_UDID>"
pnpm dev:ios:simulator --build-only
```

打开单个 iPhone 模拟器时可省略 `--simulator`，直接运行 `pnpm dev:ios:simulator`。构建脚本先生成业务 bundle 与原生静态库，再执行 `expo prebuild`、`pod install` 与 `xcodebuild`。安装包包含界面与业务两份 bundle，输出位于 `apps/mobile/generated/ios/derived/Build/Products`。

模拟器入口构建 `iphonesimulator` 包，并安装到唯一已启动的 iPhone 模拟器；没有启动的 iPhone 模拟器或同时启动多台时，用 UDID 明确指定。

真机入口构建 `iphoneos` 的 Release 包，通过 `devicectl` 安装并启动，不经过模拟器、也不使用 Metro 热更新。先在 Xcode 完成设备信任/Developer Mode、签名证书与 provisioning profile，并在根目录 `.env` 指定 `IOS_DEVELOPMENT_TEAM`：

```sh
xcrun devicectl list devices
pnpm dev:ios:device "<IPHONE_UDID>"
```

只构建真机包而不安装时用 `pnpm dev:ios:device --build-only`，此时不需要连接 iPhone。

当前 iOS bundle id 是 `com.sanwoolee.lulu`。升级时由实际签名决定 Keychain 访问条件。

## Android

```sh
adb devices
pnpm dev:android:emulator
pnpm dev:android:device "<ADB_SERIAL>"
```

`dev:android:emulator` 只匹配 `emulator-*`，`dev:android:device` 只匹配物理设备；目标唯一时自动使用，多台时把序列号作为参数或传 `--device "<SERIAL>"`。**Android 默认不会自动打开模拟器。** `variant` 默认是 `release`：构建 Release APK，并通过 `adb install -r` 安装；需要 Metro / dev client 时用 `--variant debug`，脚本会改走 `expo run:android`。`--build-only` 仅适用于 release，不需要连接设备。

可在根目录 `.env` 里指定 `ANDROID_HOME`、`ANDROID_NDK_HOME` 和 `JAVA_HOME`。Gradle APK 输出位于 `apps/mobile/android/app/build/outputs/apk`。Expo 配置、原生模块与准备脚本声明 Manifest、资源和 JNI 入口。当前 Android bundle id 是 `com.lulu.app`。

真机上如果填写本机服务地址（例如 Home Assistant 或本地语音网关），不要写 `127.0.0.1`；手机要用 Mac 在局域网内的地址，并确保防火墙放行对应端口。两端都只支持横屏。

安装包只包含 `scripts/android-abis.json` 列出的 ABI（当前是 `arm64-v8a`）。这份清单同时决定 `prepare:android` 编译哪些 Rust 目标、往 `jniLibs` 注入哪些库、写入 `gradle.properties` 的 `reactNativeArchitectures`，以及生成 `build.gradle` 里的 `ndk.abiFilters`。前三项只管自建库与 RN 模块；`abiFilters` 让预编译 AAR 里带的其它架构也不会进包。

Linux guest 只能跑 arm64：PRoot 产物、Alpine rootfs 与宿主里的 shell runner 都是 arm64 专用（`prepare-linux-shell.mjs`、`host/src/native.rs`）。Android 模拟器用 arm64 系统镜像调试，不要往清单里加 `x86_64`。

Android 性能测量：先安装 Release 包，再运行 `pnpm measure:android "<ADB_SERIAL>" --label "设备名"`。脚本自动记录设备/系统/时间/电量等环境信息，按路径采样并统计中位数、P90、P95，报告与原始日志默认写入 `docs/perf/`，口径与前置要求见[性能测量记录](../../docs/perf/README.md)。

日常 Release 开发包使用 Android 调试证书。需沿用发行渠道的证书时，使用该渠道对应的签名属性文件：

```sh
pnpm dev:android:device --build-only --signing-properties /absolute/path/to/keystore.properties
```

属性文件提供 `storeFile`、`storePassword`、`keyAlias` 和 `keyPassword`。`storeFile` 的相对路径以属性文件所在目录为基准。Gradle 构建时读取这四项，应用产物只包含签名结果。

上传商店的 AAB 使用同一个签名属性文件，直接调用 Gradle 的 bundle 任务：

```sh
export LULU_ANDROID_SIGNING_PROPERTIES=/absolute/path/to/keystore.properties
cd apps/mobile/android && ./gradlew :app:bundleRelease
```

产物在 `app/build/outputs/bundle/release/app-release.aab`；目标 SDK 为 36，仅包含 `arm64-v8a`。未设置 `LULU_ANDROID_SIGNING_PROPERTIES` 时 `bundleRelease` 仍会用调试证书签名，只能用于本机安装验证。

## 测试

iOS 模拟器用 `apps/mobile/acceptance/ios` 的 XCUITest；Android 用 `apps/mobile/acceptance/android/smoke.yaml` 的 Maestro 横屏 smoke。四类目标的命令、清场与真机手动清单见[设备测试矩阵](../../docs/HANDBOOK.md#设备测试)，Android flow 的前置和运行方式见[Android smoke 说明](acceptance/android/README.md)。

## 家居连接

在管理空间「家居」的服务绑定面板中配置：

- **米家直连**：选择账号所属地区，在登录页完成小米账号授权，再刷新设备。手机直接访问 MIoT 服务。
- **Home Assistant**：填写手机可访问的 **HTTPS** 实例地址，以及在 Home Assistant「个人资料 → 安全」创建的长期访问令牌，点击连接。地址和令牌在应用内保存。
- **离线演示**：启用演示设备后即可体验房间分类与设备卡片；操作改变本地演示状态。

如需在本机部署 Home Assistant，可运行 `docker compose -f docker-compose.home.yml up -d`，并为手机提供可访问的 HTTPS 入口。使用 HA 接入米家时，在 HA 中添加 Xiaomi Home 集成。米家直连与 HA 的设备由应用聚合到家居空间。设备能力、命令分层与卡片布局见[家居能力说明](../../docs/HANDBOOK.md#家居)。

## 应用数据

两个平台的应用包名暂时不同：iOS 用 `com.sanwoolee.lulu`，Android 用 `com.lulu.app`。iOS 换过名字是因为 `com.lulu.app` 已被其他开发者在 Apple 注册，Personal Team 无法认领，模拟器用本地临时签名所以不受影响。控制器都从原容器的业务根读取偏好、SQLite、任务记录、插件与 guest。模型、语音、家居、视频和 Codex 的凭据在应用内管理。应用进程直接连接设置中选定的服务。

当前源码结构与调用路径见[架构图](../../docs/arch/index.html)。
