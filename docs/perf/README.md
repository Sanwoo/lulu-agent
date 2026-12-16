# 性能测量记录

本目录保存可复现的移动端性能测量总结。每次运行 `pnpm measure:android` 成功完成时会默认在 `docs/perf/` 生成两个文件：`<时间>-<厂商型号 slug>.md` 报告（`--label` 仅影响报告中的显示名称），以及同名的 `.log` 合并原始日志（含预热、有效样本与失败尝试）；可通过 `--out` 改为其他目录。预检或坐标探测失败（未安装当前 Release 包、debuggable 包、未唤醒、锁屏、旧版探针标记、默认首页控件缺失等）立即退出且不创建文件；测量运行期失败保留 `.log` 便于排查。

## 测量内容

当前只测 **导航提交阶段**：

- 起点：导航回调进入统一 `navigate()` 时记录 `performance.now()`（在调用 `setManage` / `setSpace` 之前）；例如 `openSettings` / `selectSpace`（管理页 `nav-voice`）/ `home`。
- 终点：App 根组件 `Home` 的 `useLayoutEffect` 在 `manage` / `space` 新状态提交完成后记录 `performance.now()`。
- 不含：触摸分发、原生布局/绘制、首帧可见、可交互、KWS 唤醒准备、音频初始化、实时语音连接。
- 工具：`apps/mobile/ui/perf-probe.ts` 记录 `performance.now()`，在提交完成后通过 `apps/mobile/ui/client/native-bridge.ts` 的 `perfMark` 输出原生日志（Android `Log.i("LuluPerf", ...)` / iOS `NSLog`）。start/end 原生日志在耗时计算完成后输出，不计入耗时。只记录用户触发的导航，自动状态同步不记录。当前探针输出 `PERF v=2` 标记；Android 由 `adb logcat -v threadtime` 采集。

## 运行

```sh
# 先构建并安装当前 Release 包
pnpm dev:android:device "<ADB_SERIAL>"

# 默认 50 轮有效测量 + 2 轮预热，写入 docs/perf
pnpm measure:android "<ADB_SERIAL>" --label "Xiaomi 15"
```

可用选项：

- `SERIAL`：位置参数，与 `--device` 等价
- `--device <SERIAL>`：adb 序列号；默认使用唯一连接的物理设备
- `--label <NAME>`：报告中的设备显示名，例如 `Xiaomi 15`
- `--runs <n>`：有效测量轮数，默认 50
- `--warmup <n>`：丢弃的预热轮数，默认 2
- `--settle-ms <ms>`：`PERF ready` 后等待首页稳定的时间，默认 2500
- `--step-ms <ms>`：每次导航标记后的等待时间，默认 500
- `--out <dir>`：输出目录，相对仓库根目录或绝对路径，默认 `docs/perf`
- `-h, --help`：显示帮助

脚本前置要求：

- 连接的是物理 Android 设备（拒绝模拟器），已安装当前代码构建的 Release 包（拒绝 debuggable 包）；旧版 `PERF` 标记或缺少 `PERF v=2` 会在测量前坐标探测阶段直接报错退出且不创建文件。
- 设备已解锁并保持唤醒，屏幕超时关闭或开启充电常亮。
- 应用处于默认干净状态：停在默认桌面首页、无激活插件舞台、无运行中任务或展开的输入栏、未配置语音 API Key、无待处理定时聚焦/恢复事件、默认语言/主题。未配置语音 API Key 可避免自动待机在探测时弹出麦克风权限框或引入 KWS 后台监听。测量开始前脚本会先冷启动一次探测进程：从首页 `uiautomator dump` 读取 `connection-settings` 坐标，点开管理空间后读取 `nav-voice` 坐标并缓存；该探测进程随后被 `force-stop`，不进入样本。
- 每次运行单独 `force-stop` 冷启动进程，等待 `PERF ready` 后依次执行 8 步：进入设置 → 导航到语音页 → 返回首页 → 进入设置 → 返回首页 → 进入设置 → 导航到语音页 → 返回首页，分别统计首次/再次进入管理空间（设置页）、首次/再次进入语音页（管理页导航），以及从管理空间/语音页返回桌宠首页。
- 失败处理：预检或坐标探测失败立即退出且不创建文件；运行期连续 3 次尝试失败会中止并保留 `.log`；总尝试次数上限为 `totalRuns + max(5, ceil(totalRuns * 0.2))`（`totalRuns = runs + warmup`）；等待 `PERF ready` 超时 20 秒，单步等待 `end` 标记超时 5 秒。

## 口径

- 首次/冷页：每轮运行开始时先 `force-stop` 并冷启动应用进程；目标页在该进程内尚未挂载，首次进入为页面级冷页（同轮后续首次访问的语音页属于同进程冷页）。
- 再次/热页：同一进程内返回首页后再次进入，页面已挂载并隐藏保留。
- 每轮在首页出现 `PERF ready` 后静置 `--settle-ms` 再触发导航；点击坐标在测量开始前通过 `uiautomator dump` 依次读取首页 `connection-settings` 与管理空间 `nav-voice` 节点后缓存，各轮复用。
- 报告统计中位数、P90、P95（线性插值）、最小、最大；`--runs` 是有效测量轮数（各路径 n 见报告结果表：首次进入管理空间、首次进入语音页、再次进入语音页、从管理空间返回首页各 `runs` 个样本，再次进入管理空间与从语音页返回首页各 `2 × runs` 个样本）。每轮经 `LuluPerf` 过滤后的原始 logcat 按 `===== warmup-000 =====` / `===== run-000 =====` 等分隔合并保存在同名 `.log` 中。
- 探针输出 `PERF v=2 ready/start/end/drop` 标记；`drop` 表示导航被覆盖或提交状态不匹配，脚本会判定该轮失败并保留诊断信息。

## 现有记录

- `2026-12-15-151327-xiaomi-24129pn74c.md` / `.log`：旧版探针采集的历史数据，计时包含原生日志调用开销，日志为旧格式（含 `t=` 字段）；当前脚本只接受 `PERF v=2` 标记，新测量需用当前代码重新构建并安装 Release APK 后运行。
