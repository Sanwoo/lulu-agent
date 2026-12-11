# Android UI smoke

用 Maestro 对已安装的 Android 包做最小横屏冒烟：启动、进入管理空间、七个空间入口，以及每页当前可见的首屏标志（witness）。

## 前置

- Android arm64 设备或 arm64 AVD 已连接（`adb devices` 可见）。
- 已安装 `com.lulu.app`，构建方式见[设备测试矩阵](../../../../docs/HANDBOOK.md#设备测试)。
- Maestro 2.x：

```sh
curl -Ls "https://get.maestro.mobile.dev" | bash
# Maestro 启动器需要 JAVA_HOME；它不读仓库根目录的 .env。
export JAVA_HOME="$(sed -n 's/^JAVA_HOME=//p' .env)"
maestro --version
```

## 运行

先安装 Release 冒烟包。它自带 JS bundle，不受 Metro 是否在运行影响：

```sh
pnpm dev:android:device "<ADB_SERIAL>"
# 或
pnpm dev:android:emulator
```

然后运行 flow。只连接一台设备时可省略 Maestro 的 `--device`：

```sh
maestro --device "<ADB_SERIAL>" test apps/mobile/acceptance/android/smoke.yaml
```

`--variant debug` 的 dev client 需要 Metro，Maestro 启动时可能停在 dev launcher 而不是应用首页，因此不作为 smoke 的默认目标。

Flow 里的 `clearState: true` 会清掉上一次 app data；如果要在同一台设备上保留登录/模型配置做手工回归，先复制一份 flow 并去掉这一行。

## 覆盖范围

- 冷启动并进入管理空间。
- 模型、语音、家居、任务、定时、插件、设置七个入口。
- `voice-status`、`home-tab-devices`、`task-list`、`schedule-tab-rules`、`plugin-catalog`、`settings-appearance` 等首屏标志。
- 运行横屏；截图由 `takeScreenshot` 写入 Maestro 测试产物。

Maestro 选择设备时如果有多台 adb 目标，必须显式传 `--device`。完整四象限与真机清单见[设备测试矩阵](../../../../docs/HANDBOOK.md#设备测试)。
