# apps/ 逐文件代码精简与性能优化

目标与覆盖范围见 `docs/plans/2026-12-25-apps-code-slimming.md`。

## 批次 1：入口、scripts、shared

- [x] 审阅：根 `index.ts`、`acceptance/stage-crash.tsx`、`expo-plugins/`、`scripts/` 全部 ts/mts/mjs/json、`shared/` 全部代码与 i18n 目录（目录键做中英一致、全仓引用、重复键扫描）
- [x] 改动：
  - `PluginCategory` 从 `PLUGIN_CATEGORIES` 常量派生，删除重复联合声明
  - `createStageError` / `createBareStageError` 共用字段挂载逻辑，保持 `cause`/`name`/`extra` 行为不变
  - 删除 `shared/protocol/index.ts` 未使用 `RuntimeFailure` 导入
  - 删除全仓无引用的 5 个 i18n 键（`say`/`modelChannel`/`viewDetails`/`backToTaskList`/`scheduleShowAllRules`，中英共 10 行）
  - `createUiTranslator` 提升占位符正则到模块常量，避免每次翻译分配正则
  - `expo-plugins/android-host.cjs` 两次 `withAppBuildGradle` 合并为一次，保留 signing → ABI 的原始执行/报错优先级；已配置 signing 时仍继续处理 ABI
- [x] 独立子 agent 验收发现并修复：`shellCommand*`/`toolReturned`/`approvalNeeded`/`agentAwaitingAnswer` 被 `packages/lulu-runtime` 以 `@lulu:` 引用，已恢复中英 16 条；待复核修复后 diff
- [x] 验证：`typecheck`、`test:business` 248、`test:ui` 24、`test:plugins` 16、`check:boundaries` 通过

## 批次 2：agent、home、github、memory、schedule、通用业务模块

- [x] 审阅：`business/agent/*`、`business/home/*`、`business/github/pr-status.ts`、`business/memory/personal-facts.ts`、`business/schedule/*`、`tool-result.ts`、`vault.ts`、`bootstrap.ts`、`capabilities/best-effort.ts`、`prompts/device-control.ts`
- [x] 改动：
  - `agent/types.ts` 删除重复/未使用类型导入；`agent/models.ts` 抽取 HTTPS URL 校验、自定义模型登记，协议列表提升为常量，排序 rank 函数移出 comparator；`agent/runtime.ts` 抽取后台任务错误构造
  - `home/runtime.ts` 删除未使用导入，抽取初始 source 状态与 direct MIoT 传输构造，`connect()` 单飞清理去重，`listCapabilities` 排名回查由 O(n²) 改为 Map O(n)；`runtime-projection.ts` 删除未使用导入；`home/tools.ts` 抽取登录态检查
  - `github/pr-status.ts` 复用 `piFailure`，合并 fetch 与 body 读取的重复 catch
  - `memory/personal-facts.ts` 简化补齐查询上限表达式，抽取 `fact_not_found` 构造
  - `schedule/tools.ts` 删除未使用导入；`execute-quiet-hours.ts` 抽取结果构造；`execute-schedule.ts` 抽取 executionPolicy 校验；`native-adapter.ts` 复用协议层 `NativeScheduleExactAlarmStatus` 并合并时间戳展开；`runtime.ts` 抽取 `assertOpen` 与活动广播去重
- [x] 验证：`typecheck`、`test:business` 248、`test:ui` 24、`test:plugins` 16、`check:boundaries`、`git diff --check` 通过

## 批次 3：plugins/core、builtin/codex

- [x] 审阅：`core/contracts.ts`、`controller.ts`、`effect-scope.ts`、`manifest-validation.ts`、`semver.ts`、`stage-manager.ts`、`service-registry.ts`、`host.ts`、`ai-bus.ts`、`package-loader.ts`、`embodied-drivers.ts`；`builtin/index.ts`、`codex/{manifest,cloud-directory,cli-update,process,plugin}.ts`
- [x] 改动：
  - `contracts.ts` 合并重复类型导入/再导出，删除未在本地使用的 type import 约 30 行
  - `ai-bus.ts` 抽取 `registerScoped`，5 处 Set 注册/幂等释放统一；`host.ts` 迁移 prepared statement 提到循环外、`buildSnapshot` 只 clone 一次舞台 presentation、抽取 `activatePendingIfNeeded`；`semver.ts` 删除未使用解构
  - `embodied-drivers.ts` 抽取 pLUGIN scope 校验与 vision/motion 错误包装，`encodeBase64` 逻辑保持
  - `codex/plugin.ts` 抽取 `clearCloudEnvironments` 删除重复 setState
- [x] 验证：`typecheck`、`test:business` 248、`test:plugins` 16、`git diff --check` 通过

## 批次 4：builtin/undercover、vision-person-tracker

- [x] 审阅：`undercover/{manifest,words,setup,choreography,speech-coordinator,engine,lan-companion,plugin}.ts`、`vision-person-tracker/{manifest,plugin}.ts`
- [x] 改动：
  - `setup.ts` 抽取规则错误构造与存储数值回退；`choreography.ts` 复用 `shared/abortable-sleep`
  - `lan-companion.ts` 5 个认证端点统一 `authenticateRequest`，`phaseLabel` 复用公开标签表；修复内嵌副屏 JS 中未定义的 `ignoreNativeCleanup`（catch 中改为 `void error`）；嵌入脚本可解析
  - `plugin.ts` 复用 `extractPluginFailure`，抽取 `enterStageAndLan` / `applyDealTransition` / `releaseStageScope` / `syncPublicState` 精简重复分支
  - `engine.ts` 删除多余 `votesCastChanged` 包装，tally 计算 O(n²) 改 Map
  - `vision-person-tracker/plugin.ts` 复用 `uint8ArrayToBase64`、抽取 `assertNotStopped` 与 `teardownRuntime`
- [x] 验证：`typecheck`、`test:business` 248、`test:plugins` 16、嵌入脚本 `new Function` 解析通过、`git diff --check` 通过

## 批次 5：business/voice

- [x] 审阅：`index`、`types`、`contracts`、`protocol`、`conversation-store`、`conversation-window`、`failure`、`notice-queue`、`prompts`、`session-instructions`、`expression`、`credentials`、`tools/*`、`audio-pipeline`、`task-coordinator`、`turn-controller`、`sdk-transport`、`runtime`、`live-session`
- [x] 改动：
  - 新增 `shared/bounded-set.ts`，统一 `turn-controller`（settled cancel / cancelled responses）与 `sdk-transport`（suppressed responses）有界去重集合的“插入并淘汰最旧”逻辑；保持原有 toolCallResponseIds 预淘汰语义不动
  - `expression.ts` 抽取参数错误构造；`tools/index.ts` 抽取 `toolErrorFunction`；`audio-pipeline.step` 复用一次 `audio.status()` 结果计算 drained，减少高频轮询中的原生查询
  - `credentials.ts` 模型 vault key 解析改为单次解析 + 复用，避免 configuration 里最多 3 次 JSON.parse
  - `runtime.ts` 抽取 `assertOpen` / `restartAfterConfigChange` / `requeuePendingNotices`；`live-session.ts` 抽取 `VoiceStatePatch` 别名、内联 `previewSample`、复用音频 chunk identity
  - `turn-controller.ts` 删除 `handleResponseDone` 未使用参数；`tools/types.ts` 删除未使用 import；`sdk-transport.ts` 抽取 `emitToolUpdate`
- [x] 验证：`typecheck`、`test:business` 248、`test:plugins` 16、`test:ui` 24、`git diff --check` 通过
- [x] 独立子 agent 验收：见批次 2 复核（`schedule.update` 校验顺序已修复待复核）与批次 5 新验收

## 批次 6：business/capabilities、application

- [x] 审阅：`best-effort.ts`、`camera.ts`、`device-camera-frame.ts`、`device-camera.ts`、`device-motion.ts`、`lan-room.ts`、`native-port-lifecycle.ts`、`application.ts`（`bootstrap.ts` 已在批次 2 审阅）
- [x] 改动：
  - `device-motion.ts` 删除只写不读的 `lastSample` 字段与 4 处写入
  - `lan-room.ts` 抽取 `lanKernelError` 统一 3 处 PluginKernelError 包装，抽取 `updateRoomAddress` 统一 3 处地址/端口更新
  - `device-camera.ts` 抽取 `withOneshot` 统一 captureFrame/captureFaces/captureCroppedPortrait 的 holder 占用与 finally 清理
- [x] 验证：`typecheck`、`test:business` 248、`test:plugins` 16、`git diff --check` 通过
- [x] 独立子 agent 验收：见批次 3/4 复核（undercover 端口复用/错误 helper/choreography 已修复待复核）与批次 6 新验收

## 批次 3/4 验收修复记录

- [x] 独立验收发现 2 处行为变化并修复：
  - `undercover/plugin.ts` `enterStageAndLan(keepExistingPort = true)`：仅新开大厅（非 lobby 分支）传 `false`，恢复原 `ensureLanRoomOpen()` 不复用旧 preferredPort 语义；其余分支保持 `keepExistingTokens: true`
  - 恢复 `toPluginFailure` 原始字段读取语义（不解析消息前缀、不拼接 cause），不再复用会改变诊断字段的 `extractPluginFailure`；`rethrowWithStage` 恢复原默认 code 行为
  - `choreography.ts` 恢复原 `defaultAbortableSleep` 实现（不复用带 `unref` 的 shared 版本，保持定时器存活行为一致）
- [x] 验证：`typecheck`、`test:business` 248、`test:plugins` 16、`git diff --check` 通过

## 批次 7：quickjs-host

- [x] 审阅：`adapters/*`（fetch、form-data、oauth-callback、plugin-ports、preferences、schedule-native、websocket、xiaomi-camera）、`client/*`（commands、handlers、session）、`controllers/*`（models、plugins、schedule、tasks、home、voice）、`entry.ts`、`native-ports.ts`
- [x] 改动：
  - `client/commands.ts` 删除未使用 `UserActionRef` / `ModelCredentialsInput` import
  - `controllers/home.ts` `setForeground(false)` / `setVisible(false)` 共用 `deactivateHome()` 递减重复清理；`miot.logout` 未使用参数改名
  - 其余文件评估为已收敛（事件合并/长轮询单消费者/某类状态去重/有界写入队列等保持），无额外改写
- [x] 验证：`typecheck`、`test:business` 248、`test:ports` 6、`git diff --check`、`tsc --noUnusedLocals --noUnusedParameters`（quickjs-host）通过

## 批次 8/9：ui 核心、首页、舞台、人脸、管理界面

- [x] 审阅：`ui/App.tsx`、`ui/client/*`、`client-events`、`use-startup-connection`、`voice-level`、`voice-status`、`motion`、`orientation`、`perf-probe`、`radius`、`font`；`ui/home/*`；`ui/stage/*`（含 `posture-geometry`、`PluginStageShell`）；`ui/face/*`（`RobotFace`、`SkiaFaceCanvas`、`skia-path`、`face-style`、`face-recipes`、`face-drawing`）；`ui/management/*` 全部（含 seven spaces 与子组件、`qr-matrix`、`schedule-form`、`task-trace-model`、`voice-permission`）
- [x] 改动：
  - `App.tsx` 删除未使用 `ClientEvent` 导入；`ui/client-events.ts` 合并同路径类型导入
  - `HomeConversation.tsx` / `task-interaction.tsx` 用 `useMemo` 缓存 `createTranslator(translate)`
  - `RobotFace.tsx` 给静态 `StageBackdrop` 加 `memo`，避免 App 快照事件重绘时反复录制环境层 Skia picture
  - `face-drawing.ts` `parseCssRgba` 增加 128 条有限缓存（drawHead/背景每帧颜色解析）、删除 `ringLevelFor` 未使用 `glow` 参数
  - `management/plugins/qr-matrix.ts` mask 评估移除无用的 `isFunction` 深拷贝；Rule 3 模式数组提升为模块常量，避免每个窗口重复分配
  - 其余文件逐项评估（`useVoiceLevel` 独立订阅、memo 管理页、Workbench 滚动恢复、drawer/手势/face lease 等保持），未做无收益改写
- [x] 验证：`typecheck`、`test:ui` 24、`test:face` 9、`test:business` 248、`git diff --check`、`tsc --noUnusedLocals --noUnusedParameters`（app tsconfig）通过

## 批次 5/6 验收修复记录

- [x] 批次 5 验收 PASS WITH CAVEATS；`credentials.ts` 的 vault 解析进一步加条件下限（全量自有 key 已配置时不解析 model vault），消除额外解析 caveat
- [x] 批次 6 验收 PASS WITH CAVEATS；`lan-room.ts` 的 `rebindRecord` 通过 `updateRoomAddress(record, info, true)` 恢复原 `record.port = info.port` 无条件赋值语义，消除 0 端口边界差异

- [x] 批次 1/2 验收均通过（FAIL 项已修复并复核 PASS）
- [x] 批次 3/4 验收 FAIL 项已修复并复核 PASS（undercover 端口复用/诊断字段/choreography）
- [x] 批次 5 验收 PASS WITH CAVEATS（audio status 快照与 credentials 多解析）；credentials 条件下限修复已提交
- [x] 批次 6 验收 PASS WITH CAVEATS（lan-room 0 端口边界）；`rebindRecord` forcePort 修复已提交
- [x] 批次 7 验收 PASS WITH CAVEATS（home deactivate 异常顺序）；`deactivateHome(refreshAfterCancel)` 精确顺序修复已提交
- [x] 批次 8/9 验收 PASS（独立子 agent，typecheck/test:ui/test:face/test:business 全部通过）
- [x] `host` 验证：`test:host`（49 Rust 单测 + 5 business_thread + network probe 构建）通过（2026-12-25 最终复测见批次 10–12）

## 批次 10：host Rust 源码（`host/src/**`、`host/build*.rs`）

- [x] 审阅：`host/build.rs`、`build_audio.rs`、`src/lib.rs`、`android.rs`、`apple.rs`、`native.rs`、`engine.rs`、`fetch.rs`、`fetch/*`、`timers.rs`、`websocket.rs`、`ports/*`、`platform/error.rs`、`app_epoch.rs`、`application_lifecycle.rs`、`sensor_clock.rs`、`credentials_*`、`login_browser*`、`linux_shell*`、`audio*`、`camera/*`、`device_camera/*`、`device_motion/*`、`lan_room.rs`、`schedule_native/*`；并按 audio/camera、device_camera/motion、schedule/lan/websocket/tests 四路由独立只读子 agent 逐行复核（报告中的 cfg 平台代码均保留，未按桌面 dead_code 误删）
- [x] 改动：
  - `build.rs` / `build_audio.rs`：缓存 target OS/arch 环境读取，避免重复 `env::var`，合并 iOS 架构映射
  - `device_camera/mod.rs`：删除整个未使用的 `TOKIO_HANDLE` / `tokio_handle` / `Session.runtime` 链；抽取 `session_open_params`、`wait_for_frame`（消除 capture_frame/capture_faces 两段等待循环）、`is_valid_portrait_key`、`facing_code` 与 `DetectedCameraNativeFace::normalized`；portrait 路径去掉 String/PathBuf clone 和二次 join；`status/close_session/insert` 先释放 owned 锁再执行 FFI/close；sample preview 使用 `facing_code`
  - `device_camera/sample_jpeg.rs`：删除未使用的 `ZIGZAG`，DQT 直接写 64 字节 8；DC Huffman LUT 改 `const fn` 常量；`device_camera/android.rs` faces 解析改栈上 `[f32; 48]` + `read_faces` helper；`android/ios.rs` 复用归一化/`sanitize_positive`/`facing_code` 并合并 permission JNI 字符串读取
  - `device_motion/mod.rs`：删除只写不读的 `SessionInner.id`（每次 open 少一次 String clone）；`sensor_kind` 改 `&'static str` 消除每帧采样 String 分配；status 字符串稳态不再每帧重建；`read_next_sample` 先 `enable()` Notify 避免丢唤醒的 100ms 延迟；`status/stop_session/start_sample` 释放 owned 锁后再锁 state/关闭；`device_motion/android.rs` looper 指针改 `AtomicUsize`；`android/ios.rs` 复用标准 sink 路径
  - `audio/kws.rs`：`KeywordSpotter` 复用 `Vec<f32>` 采样缓冲；`audio/android.rs` `retire_played` 空队列提前返回、采集线程复用 PCM bytes、缓存原生采样率、权限只查询一次、合并 focus tick 判断、抽取静态无参 JNI helper/interruption 文案；`audio/ios.rs` 单声道 tap 回调跳过整段 mono Vec 分配并只查询一次 permission
  - `camera/cloud.rs`：`api()` 成功结果用 `Value::take()` 替代整棵 JSON clone；抽取 `handle_captcha`；`refresh_captcha` 用 `mem::take` 省 String clone；`verify_ticket` 只分配一次 trimmed ticket；非 cn 区域 URL 合并为单次 format；`cloud_request` 改栈上 `[u8;12]` nonce、`cloud_with_nonce` 用增量 SHA256 与 `[u8;32]`；`hex` 查表；`encrypt_media` 单次 Vec 分配 + `apply_media` 统一 ChaCha20 初始化；`Client::builder` 公共配置收敛；`debug`/`error` 文案用 `write!` 避免临时 String
  - `camera/mod.rs`：`Consumers::attach`、`Session::is_live`、`account_current` 收敛 5 个账号动作、`current()` 复用 `token()`、Android/iOS 共用 `close_all_sessions()`、`cancel_login` let-chain、close 锁外释放
  - `camera/transport.rs`：`message()` 预留精确容量；`send_command` 一次构造完整 CS2 命令帧（去掉中间 Vec/realloc/整包拷贝）；LAN reader 复用 packet Vec、channel 改 `[Vec<u8>;2]` 去 HashMap 查找
  - `websocket.rs`：入站 `Packet::Text/Binary` 直接保存 `Utf8Bytes`/`Bytes` 消除文本帧 String 复制与二进制帧复制；HTTP 拒绝体不再整段 `to_owned` 后二次截断；排队 command 关闭错误不再 clone 整个成功结果；按 `close_deadline` 逻辑保持不变
  - `schedule_native/mod.rs`：新增 `trim_owned` 复用已干净 String；alarm 去重改 `entry` 一次查找、quiet days 改 `u16` 位掩码去重；notification id 用 `take`；移除 Desktop 模拟的死 `grace_handles` 状态；`push_event` 仅 test 编译；permission 测试改真实 `permission_request` 且同步 `#[test]`；`device_camera/android+ios` 等平台重复构造抽 `ScheduleExactAlarmStatus::unavailable` / `ScheduleKeepAliveState::inactive`，删除冗余 `jdouble` cast、抽取 iOS FFI error helper
  - `lan_room.rs`：`header_text` 改 `Cow<str>`、新增 `lossy_string` 复用合法 UTF-8 Vec、`percent_decode` 无转换 fast path、`sanitize_header_value` 接收 owned String 避免干净头两次分配、`contains_ascii_ignore_case` 替代临时 lowercase、`close()` 用 `mem::take` 移出三容器一次释放、抽取 `closed_response`/`wait_response`/`close_all`、`next_request` 改 `&self` 并合并 background atomic 读取、删除 bind 不可达 closed 分支、`HostInner::open_room` 仅 test 编译、`open_room_with_port` 去掉重复 id/port 过滤与锁内 close、`close_room` 锁外 close
  - 其余逐项评估：`engine.rs`/`fetch.rs`/`timers.rs`/`native.rs`/`ports/*`/`login_browser*`/`linux_shell*`/`error.rs` 等保持原有错误顺序与并发语义，仅落实等价清理；未做会改变错误诊断文案的 `format_motion_error` 统一、云 API 状态详情改写、原地解密等
- [x] 验证：`cargo test --locked`（49 lib + 5 business_thread + doc）通过；`cargo check --locked --all-targets` 通过；`cargo check --locked --target aarch64-apple-ios` 与 `--target aarch64-linux-android` 通过（使用本地 caches/NDK）；`git diff --check` 通过
- [x] 行数变化：`host/src` + `build*.rs` 27 文件 +789/−845（净 −56 行）

## 批次 11：原生 Java/ObjC/C/Kotlin/Swift 与 host tests

- [x] 审阅：`host/native/**`（FetchSession.m、android/*.java、ios/*.m、linux/ish_host.m 与 tests）、`modules/lulu-host/**`（Kotlin/Swift/h/Android/iOS 代码，排除 generated/build/licenses）；独立只读子 agent 逐文件报告后由主 agent 复核落地
- [x] 改动：
  - `CameraMedia.java`：缓存 GL program 的 4 个 uniform/attribute location；复用 `MediaCodec.BufferInfo`
  - `DeviceCameraBridge.java`：删除 `onConfigured` 重复 FPS range 重算/设置；空 faces 用静态常量；复用 `faceCandidates` scratch；复用 YUV 行缓冲；`decodeUprightBitmap` 接受已算出的 rotation/mirror；预览帧复用 Paint/Matrix/Rect/ByteArrayOutputStream；删除未调用 `Preview.destroy()`/`destroyed` 死代码
  - `LuluAudioBridge.java`：不可变 `AudioAttributes` 提为静态常量
  - `ScheduleBridge.java` / `ScheduleKeepAliveService.java`：删除 Alarm Intent 未被读取的 `silent` extra 及参数、删除 Service Intent 死 extras/常量；`getRolling24hUsedMs` 只序列化一次；规则集合未变化时跳过 JSON 持久化；抽取 `resetStateLocked` / `stopServiceQuietly` 收敛重复状态重置
  - `CameraMedia.m`：静态缓存 codec parameter types 数组；`_payload` NSMutableData 跨帧复用；`LCRealtimeMs` 用 `clock_gettime` 替代每帧 NSDate 分配
  - `DeviceCamera.m`：新增 `LCRealtimeMs` 替换 4 处高频 NSDate；抽取 `LCEncodeCGImageJPEG` 合并 jpeg/crop 重复编码流程；`reconfigure` 无变化时跳过 session queue/帧率锁
  - `DeviceMotion.m`：提取 `LDMDeviceMotionUnavailableReason` 复用可用性检查
  - `ScheduleNative.m`：drain events 直接把 NSData 字节复制为 C 字符串，避免 NSString 编解码往返；JSON 输入用 `dataWithBytesNoCopy` 零拷贝包装
  - `ish_host.m` 缓存 `prefix.UTF8String` 指针；`LuluHostModule.kt` rootfs copyTo 缓冲提升到 64 KiB；`DeviceCameraPreviewView.swift` 轮询响应直接 `Data(bytes:count:)`
  - `host/tests/business_thread.rs`：抽取 `desktop_ports()`、`start` 改 `impl Into<String>`、去掉调用点冗余 `.into()`；`network-probe.ts` 抽取 `AUTHORIZATION` 常量
- [x] 验证：`swiftc -parse` 通过（LooiAcceptance.swift、DeviceCameraPreviewView.swift）；`xcrun clang -fsyntax-only -fobjc-arc -fblocks` 通过（CameraMedia.m、DeviceCamera.m、DeviceMotion.m、ScheduleNative.m）；Java 环境无 JDK 无法本地 javac，已逐行复核 diff；`cargo test --locked` 通过（同上）
- [x] 行数变化：`host/native` + `host/tests` + `modules` 14 文件 +203/−211（净 −8 行）

## 批次 12：`acceptance/`、`test/`

- [x] 审阅：`acceptance/ios/LooiAcceptance/LooiAcceptance.swift`、`acceptance/stage-crash.tsx`、Android smoke yaml/README、`test/**` 全部 TS（含 helpers、fixtures、business tests）；独立子 agent 分 4 路逐行审计后由主 agent 复核落地；经 `git grep` 确认 `test/business/fixtures/voice-recall-16k.pcm` 全仓无引用后删除
- [x] 改动：
  - `LooiAcceptance.swift`：抽取 `launchLandscapeApp`（保留 compact <600 断言与超时）、`attachScreenshot`、`stageCrashText`、`exitUndercoverStage`、`relaunchIntoPluginCatalog` 合并重复启动/截图/退出/重启流程；删除仅在默认 true 下的 `revealItem` `scroll` 分支、`waitFor*` 未用 `app` 参数与 `reveal` 逐次滚动 print；保留所有原等待/断言/文案
  - `test/helpers/async.ts`：承接公共 `check` 与 `flush`，`voice-async.ts`/`voice-sdk.ts` 复用导出；`voice-async.ts` 新增 `createPassiveAudio` synced stub；`helpers/factories.ts` 新增 `createVoiceVault`
  - 测试 helper/去重：删除 4 个 fixture 重复本地 `check`、多个本地 vault/audio/Socket 改用共享 `createMemoryVault`/`createPassiveAudio`/`MockVoiceSocket`（`schedule-voice-tools`、`schedule-voice`、`voice-notice-queue`、`voice-expression`、`voice-endpoint`、`voice-openai-fixtures`、`voice-wake-fixtures` 等）；`plugin-lifecycle` 去除动态重复 import；`schedule-*` 删除死 import/空断言/死 gate 变量/未用返回值字段；`plugin-ecosystem-dag/vision` 删除与 `t.after` 重复的清理；`plugin-host-v2` / `plugin-embodied-ai-voice` 删除纯别名与合并坏 SemVer 数组循环；`semver-differential` 合并重复比较循环并减少重复 `semver.satisfies` 求值；`helpers/schedule.ts`/`helpers/native-ports.ts` 删除只写不读的 dead 字段并复用 stacks；`voice-expression` 显式过期测试改用 mock timers 去掉 1.05s 真实等待
  - 测试覆盖契约：`undercover` 重复 fake LAN port 收敛到 `helpers/undercover.ts`（支持 preferredPort）并抽取 `readUndercoverState`/`sendUndercoverCommand` 供 3 个测试复用；删除确认无引用 fixture；未删除/弱化任何有效行为断言（smoke/yaml、snapshot 等保留；未合并不同 fake 的特殊钩子）
- [x] 验证：`pnpm --filter @lulu/mobile typecheck`、`test:business` 248、`test:ui` 24、`test:face` 9、`test:plugins` 16、`test:ports` 6、`check:boundaries`、`git diff --check` 全部通过；`cargo test --locked` 通过（49 lib + 5 integration）
- [x] 行数变化：`acceptance` + `test` 40 文件 +318/−773（净 −455 行；含删除 142 KiB fixture）
- [x] 批次 10–12 独立子 agent 验收：初检 FAIL（1 项：Android `device_motion` 将 `looper_ptr` 改 `AtomicUsize` 后 `ALooper_wake` 存在与 worker 退出竞态）；已恢复原 `Arc<Mutex<Option<usize>>>` 持锁 wake 方案并采纳 3 处可选清理，复核 **PASS**（`ses_d5688b881ffeXLag41IxeSJ23W`）
- [x] 验收修复后复测：`git diff --check`、`cargo test --locked`（49+5）、`cargo check --locked --target aarch64-linux-android`、`cargo check --locked --target aarch64-apple-ios`、`typecheck`、`test:business` 248、`test:ui` 24、`test:face` 9、`test:plugins` 16、`test:ports` 6、`check:boundaries`、`test:host` 全部通过

### 累计统计（截至批次 12，未提交工作区）

- 总改动 135 文件，+2228/−2904（净减少 676 行，含本文档记录）；另新增 `shared/bounded-set.ts`、`docs/plans/2026-12-25-apps-code-slimming.md`
- 批次 10：27 文件 +789/−845（净 −56）；批次 11：14 文件 +203/−211（净 −8）；批次 12：40 文件 +318/−773（净 −455）
- 全部受版本控制源码范围已逐文件审阅/评估：批次 1–12 覆盖 `apps/mobile` 需审阅目录；排除 generated/ios/android/host target/node_modules/assets/第三方 license

# 全链路体验优化（继续）

- [x] 首页错误与回复：错误胶囊只显示可理解原因，完整诊断保留在回复弹窗的“查看诊断”；正常回答在回复弹窗使用 `MarkdownReply` 渲染 Markdown（并 `useMemo` 缓存解析结果）
- [x] 任务页/交互弹窗：任务列表与详情错误统一 `FailureLine`（`task-error`，保留诊断）；`TaskInteraction` 错误统一 `FailureLine`（`interaction-error`）；回答输入框增加占位文案（有选项时为“或输入其他回答（可选）”）；提交中主按钮显示“处理中…”防止重复点击无反馈
- [x] 设置/语音反馈生命周期：设置保存成功 2.5s 自动收起、离开隐藏空间清空；语音保存成功 2.5s 自动收起、不可见时清空局部失败与已保存提示
- [x] 定时：勿扰时段删除增加确认弹窗（与规则删除一致，中英文文案补齐）；规则/时段保存中按钮显示“正在保存…”
- [x] 可访问性：App 启动失败页 Retry 按钮补充 `accessibilityLabel`
- [x] 自动化回归：`pnpm typecheck`、`test:ui` 24、`test:business` 248、`test:plugins` 16、`test:face` 9、`check:boundaries`、`swiftc -parse` 通过
- [x] iOS 模拟器实跑回归（验收子 agent，PASS WITH CAVEATS）：`testHomeInputErrorSubtitleAndLifecycle` 通过，`reply-error` 弹窗显示可理解消息且 `reply-error-diagnostics/reply-error-detail` 保留 `agent.run | ...` 诊断；设置开关“已保存”自动收起实测约 2.5s 且重复切换/语言切换无残留；语音切服务商“已保存”自动收起且隐藏后清空；紧凑 `testCompactSevenManagementSpaces` 通过
- [x] 根据验收观察补齐边界：Settings 离开隐藏时 pending 完成的 Promise 不再把隐藏页置回 saved（`visibleRef`）；VoiceSpace 隐藏时后到的局部失败也会清空（effect 增加 `failure` 依赖）；回复弹窗失败视图让位于 `voiceReply`；摄像头未登录按钮改显式“登录小米视频”；定时规则索引增加“也可以直接对 Lulu 说：每天早上 8 点提醒我”的自然语言提示
- [ ] 未实跑（记录）：正常 Markdown 回复弹窗（无可用模型）、TaskInteraction 占位/处理中、任务错误态、勿扰删除确认、启动失败页、Android、真实凭据链路；最终边界修补仅通过 typecheck/单测/边界检查（未重新跑模拟器）

# 设置体验优化

- [x] Phase 0：基线检查（`pnpm typecheck`）、进度拆分与最终全量回归
- [x] Phase 0：`pnpm --filter @lulu/mobile test:ui` 已新增并运行（由 18 项扩到最终 24 项）
- [x] Phase 1（P0）：配置状态模块 `settings-status.ts`（纯函数 + 单测）、设置总览单页（无二级钻取）、首页模型缺失引导 CTA、GitHub 令牌迁移到设置并修复勿扰权限行 meta
  - [x] `pnpm typecheck`、`test:ui` 18 通过；提交 `364d87a`
  - [x] 阶段验收：由最终验收子 agent 统一在 iOS 模拟器宽屏/紧凑实跑与自动化测试覆盖（见 Phase 3 验收记录）
- [x] Phase 2（P1）：统一失败/成功反馈（`presentFailure` + `FeedbackLine`，模型/语音/设置/GitHub 接入）、模型页推荐分组与高级折叠/Key 帮助/`hint` 透传、语音页主路径重排与端点折叠
  - [x] `pnpm typecheck`、`test:ui` 22 通过、`test:business`（248 通过）；提交 `3ee488f`
  - [x] 阶段验收：由最终验收子 agent 统一在 iOS 模拟器宽屏/紧凑实跑与自动化测试覆盖（见 Phase 3 验收记录）
- [x] Phase 3（P2）：插件/家居/定时普通用户化、系统权限与侧栏标签、文档与验收
  - [x] 插件：详情页真实 `Toggle`（保留 `plugin-toggle`）、未满足依赖常显/版本与已满足依赖及执行详情进「高级与诊断」、错误改用 `FeedbackLine`；Codex 执行日志/CLI 管理折叠、Cloud 分支兼容提示折叠、`复制输出路径` 入 i18n；Vision 默认仅保留权限/校准/抓拍/跟随，灵敏度/性能用直觉档位并保留底层映射、原始 EMA/FPS 仅在高级显示；UndercoverSettings 文案接入 i18n 不再手写 `local()`（舞台/对局视图未在本次范围）
  - [x] 家居：服务绑定改为「米家账号（含小米视频账号合并说明）/ Home Assistant / 离线演示 / 连接状态与高级（保留 `home-service-sources`）」；来源开关、诊断 JSON 与停用连接收进高级并默认折叠；设备/房间回执改用 `FeedbackLine` 保留诊断展开
  - [x] 定时：新增 `schedule-form.ts` 纯函数（测试通过）；规则表单默认只显示一次/每天/固定间隔 + 时间与间隔快捷项，Cron 与执行策略进高级；勿扰增加每天/工作日/周末快捷；自动跟进移到规则索引顶部并带说明；表单错误统一 `FeedbackLine`；`schedule-form.ts` 增加 `test/ui-schedule-form.test.ts`
  - [x] 系统权限：新增 `SystemPermissionsSection` 供设置总览与定时勿扰页复用；设置页统一显示麦克风/通知/精确闹钟，麦克风授权入口跳到语音页
  - [x] 侧栏：`ManagementShell` 导航轨宽最终为 68pt、图标下增加 12pt 短标签（遵守 DESIGN 字号下限与英文 Schedules 宽度；解释器断点同步更新）
  - [x] 文档：更新 `apps/mobile/DESIGN.md` §4.1（模型/语音/家居/定时/插件/设置及导航轨 68pt 描述）
  - [x] 独立子 agent 审查及修复：禁用无语音能力时的语音导航入口并守卫 `openSpace`；同步 iOS 验收脚本（模型/定时/语音先展开高级、Vision 新权限文案、插件 Toggle 改为状态断言、插件错误先展开诊断、删除 Toggle 旧标签断言）；移除导轨字号缩放保持 12pt 下限并更新注释；GitHub 校验/保存/清除改 `operation` ref 锁并显示校验中/保存中反馈；系统权限错误 testID 可复用（Schedules 保留 `schedule-error`）；Voice/Vision wire 错误不再把原始 `@lulu:` 当诊断；家居回执诊断保留 status/reasonCode/diagnostics JSON；设置页反馈补 `preference-error` 别名并把任务确认与系统权限收进“自动化与权限”分组；`App` translator 用 `useMemo` 稳定并补齐相关 effect 依赖；勿扰“每天”兼容空 days；锁定态规则隐藏不可用“收起高级设置”；HomeSpace 残留硬编码文案入 i18n；`navRowNested` 提到 44pt、`feedbackToggle` 加 `minWidth: 44`
  - [x] 验收：`pnpm typecheck`、`test:ui` 24、`test:plugins` 16、`test:face` 9、`test:business` 248、`check:boundaries` 通过；`swiftc -parse` 校验 iOS 验收脚本语法通过
  - [x] 独立验收子 agent 两轮验收（结论均 PASS WITH CAVEATS）：
    - [x] 自动化与 i18n 一致性探针通过（catalog 240 / extra 308 / plugins 127 / runtime 117 中英键与占位符一致）
    - [x] iOS 模拟器宽屏（iPhone 18 Pro Max 956×440）实跑：设置总览状态/保存反馈、模型服务商 4→13 与高级前后字段、Key 帮助、语音高级前后端点、插件/定时高级折叠、家居 4 分区、导航轨、首页模型 CTA；既有 `testPluginCatalogSearchFilterEnableDisableAndPermissionStates` 通过
    - [x] iOS 模拟器紧凑（Display Zoom 568×320）实跑：单栏设置总览、语言切换与恢复、全英文导航、模型/语音/定时/家居新分区与高级流程、`settings-plugins` 可达；既有 `testCompactSevenManagementSpaces`、`testCompactModelAndScheduleCore`、`testConfigureCompactDisplayZoom` 通过
    - [x] 第二轮复核修复：`Toggle` 改外层 Pressable（最小 44pt 热区 + 无障碍 switch，内层 `pointerEvents="none"` Switch）实测 frame 63×44 且点击切换 value 通过；`SystemPermissionsSection` 改 `onFailure` 回调使 Schedules 仅保留顶层 `schedule-error`、Settings 保留 `system-permission-error`；导轨 68pt/60pt 标签容纳英文 Schedules；小米 MiMo 补 `keyUrl` 并实测 Key 帮助出现；`rail-icons.ts`/progress 文案一致；VoiceSpace `savingRef` 重入锁
    - [x] 第二轮复核命令：`pnpm typecheck`、`test:ui` 24、`test:plugins` 16、`test:face` 9、`test:business` 248、`check:boundaries`、`git diff --check`、`swiftc -parse` 通过；iOS 模拟器重新构建并跑新探针与既有插件用例通过
  - [ ] Android 真机/模拟器横屏验收未执行（本机无 `adb` 设备）
  - [ ] 未实跑路径（记录待后续）：系统权限失败回调运行时渲染、VoiceSpace 慢接口并发连点、真实凭据链路（GitHub 令牌校验/模型凭据/语音/家居账号）、其余 iOS 全量验收脚本用例

# 设置体验优化 · 代码精简与性能优化

- [x] 代码精简（保持功能/体验不变）：
  - [x] 错误反馈收敛：新增 `FailureLine` 并让 `FeedbackLine` 直接接收 `Translator`，删除 10 处重复 `failureLabels/feedbackLabels/errorLabels` 声明与 20 处重复失败 JSX；合并 `presentFailure` 的两个相同分支
  - [x] 清理冗余：删除 `SetupItem.target`、`RuleFormMode.showPolicy`、`ModelFieldInput`、未使用 imports/变量/解构参数（`ScheduleTrigger`/`MessageKey`/`compactFormTitle`/`MANAGEMENT_SPACES`/UndercoverStage 4 个参数），移除 HomeServices 未用 `language` prop
  - [x] i18n 去重：`quietPresetEveryDay`→已有 `quietEveryDay`、`undercoverCancel`→已有 `cancel`、`visionSensitivityBalanced`/`visionPerformanceBalanced`→`visionBalanced`；删除未用 `settingsSections`、`pluginBackToList`
  - [x] 净变化：源码净减约 28 行、含测试共净减约 30 行（`git diff --numstat`）
- [x] 性能优化：
  - [x] `ManagementShell` 对七个空间加 `React.memo`，App 的 `navigate/home/selectSpace/openTask/newConversation/continueConversation` 与 `openSpace` 改 `useCallback`；隐藏的常驻空间跳过无关快照事件重渲染（同时保留旧 `snapshot.voice` 守卫）
  - [x] `VoiceSpace` 将波形拆为 `VoiceWave` 独立订阅，`useVoiceLevel(active)` 在空间不可见时停止订阅 ~15Hz 电平；可见时仅波形自身重渲染，不驱动整页重渲染
  - [x] `PluginsSpace` 的 `t` 与过滤结果 `cards` 加 `useMemo`，避免 `pluginOutput` 更新时重复过滤；`App translate` 保持 `useMemo`
  - [x] Voice/Vision 的原始错误改走 `presentFailure(raw, translate)` 统一生成消息/诊断；`VoiceSpace.savingRef` 仅对凭证保存类操作加锁，非凭证操作保持原并发行为
- [x] 验证：`pnpm typecheck`、`test:ui` 24、`test:plugins` 16、`test:face` 9、`test:business` 248、`check:boundaries`、`git diff --check`、`swiftc -parse` 全部通过
- [x] 独立验收子 agent 回归：PASS WITH CAVEATS；iOS 模拟器宽屏 956×440 与紧凑 568×320 实跑通过（设置状态/保存与语言切换、模型/语音高级折叠、插件 Toggle 切换与冷启、七空间 rail 导航与 memo 语言刷新、空间往返波形正常、紧凑单页与 60×44 导航轨）；发现的 `openSpace` 语音守卫与 `savingRef` 范围问题已修复并复测类型/单测
- [ ] 未验证：高频 `voice.level` 的运行时订阅计数/profile 未单独量化；Android 与真实凭据链路仍未实跑

# 管理界面统一布局重构

- [x] 设计图与规范：`docs/plans/2026-12-17-management-layout-redesign.html`（七页面 + 窄屏回退，深浅主题预览）
- [x] 共享控件 `Workbench` / `NavRow` / `Section` / `IndexCaption`：横屏索引栏 264pt + 内容栏 ≤560pt（工作区上限 860pt 居中），窄屏 <600pt 单栏钻取，`indexScrollKey` / `detailScrollKey` 独立恢复滚动
- [x] 迁移设置、插件、模型、语音：设置分区导航；插件搜索 + 分类 Select + 列表 / 详情；模型服务商列表（多通道展开子行）+ 接入配置与可用模型；语音状态 / 服务配置；插件设置与 VideoLogin 改单列
- [x] 迁移任务、定时、家居：任务历史 / 详情标签页；定时规则与勿扰（来源 Select、系统设置入口）；家居房间 / Bento 网格 / 设备控制钻取与服务分区表单
- [x] 平铺筛选/地区/来源/服务商按钮收进 `SelectRow` 或索引栏；插件分类改为只列当前存在的分类
- [x] 更新 `DESIGN.md` §4/§6/§9 与 iOS 验收脚本（`model-index` 入口、定时返回后切标签、插件返回标签、语音窄屏服务配置入口）
- [x] `pnpm --filter @lulu/mobile typecheck`、`test:ui`（16）、`test:plugins`（16）、`test:business`（248）、`check:boundaries` 通过
- [x] 断点改为内容区宽度：`ManagementShell` 按扣除 52pt 图标轨与 40pt 内容内边距后的可用宽度判断（窗宽 ≥ 692pt 才双栏），667×375 与 568×320 均走单栏钻取
- [x] iOS 模拟器宽屏（956×440，iPhone 18 Pro Max）实跑：临时探针逐页访问七个空间并截图核对（设置审批、插件 Undercover、模型 Qwen 多通道展开、语音、任务、定时规则/勿扰、家居房间与服务绑定）；`testPluginCatalogSearchFilterEnableDisableAndPermissionStates` 与 `testVoiceEndpointOverridePersistsAndClears` 通过
- [x] iOS 模拟器紧凑（568×320，iPhone SE + Display Zoom）实跑：`testCompactSevenManagementSpaces`、`testCompactModelAndScheduleCore` 通过；临时探针覆盖设置/插件/模型/语音/定时/家居窄屏索引与钻取详情并核对截图，修复家居网格窄屏标题重复
- [x] Android 真机横屏（24129PN74C / Android 17 / arm64，serial `931024f`，重建并保留 app data 安装 Release APK）：
  - [x] `adb + uiautomator` 等价的 smoke 覆盖七个空间首屏标志；Maestro CLI 的 driver APK 仍被 MIUI 以 `INSTALL_FAILED_USER_RESTRICTED` 拒绝安装，未用 Maestro 跑通（同既有记录）
  - [x] 模型：服务商列表、Qwen 三条通道子行展开与切换（详情更新为百炼按量 API）、自定义兼容端点（`+ 兼容 API · 当前使用`）与兼容协议 Select 三选项打开/关闭
  - [x] 家居：离线演示设备开启 → 房间列表与 Bento 网格、调整布局进入/退出（未保存变更）、书房设备卡片 → 设备控制详情 → 返回网格、服务绑定五分区、地区 Select 打开/关闭、关闭家居恢复 disabled（刷新按钮重新禁用、空态恢复）
  - [x] 定时：规则/勿扰标签、勿扰开关与状态、系统通知权限/精确闹钟/GitHub 只读令牌表单、添加时段与新建规则表单打开/取消（未落盘）；当前规则/勿扰时段为空故来源筛选与时段行未呈现
  - [x] 插件分类 Select 与 Undercover 详情、语音服务商 Select 弹层开关、设置分区与任务审批单选、任务历史与执行过程标签
- [x] iOS 紧凑任务/插件子页：在 lulu-compact（568×320）通过应用流程临时配置无效 DeepSeek Key 并提交真实任务，数据库产生 9 条 `runtime_tasks`（含 1 条由遗留定时规则触发）；随后清除临时凭证恢复未配置；`testCompactActualTaskAndPluginSubpages` 通过
- [x] 其余相关 XCUITest：宽屏（956×440）`testHomeInputErrorSubtitleAndLifecycle`、`testUndercoverFiveSlotsAndStageExit` 通过；修正验收脚本过期错误码断言 `ERR_JUDGE_SPEECH_INTERRUPTED` → `ERR_UNDERCOVER_SPEECH_INTERRUPTED`

# 模型页选择器与键盘避让

- [x] 服务商、多通道接入方式与自定义兼容协议改为 Select 行，自定义端点协议由上移选择器呈现，记录行不再重复协议
- [x] Android 键盘避让：剩余高度不足时收起页头，键盘显示 / 滚动区尺寸变化后把聚焦输入框（含标签）滚入可见区，Select 弹出前收起键盘
- [x] 真机横屏验收（2026-12-17，Android 真机 `24129PN74C` / Android 17 / arm64，serial `931024f`，Release APK）：
  - [x] 服务商 Select 列出 13 个品牌且当前项带勾选；切到小米 MiMo 出现接入方式 Select 行（普通按量 API / 国内 / 新加坡 / 欧洲 Token Plan），切换后端点地址更新；切回自定义兼容端点恢复协议 Select 与端点字段
  - [x] 单通道 OpenAI 不显示接入方式行，保留渠道标题与认证块（OAuth → API Key）；左栏下滚可见协议 / 凭证 / 默认模型记录行
  - [x] 兼容协议 Select 三个选项（OpenAI Chat Completions / OpenAI Responses / Anthropic Messages）切换后当前值即时更新，并恢复默认项
  - [x] 键盘展开时页头收起；左栏服务端点、API Key 与右栏自定义模型 ID 聚焦后连同标签滚入键盘上方可视区（`focused=true`，输入框 bounds 位于键盘上沿以上）
  - [x] 键盘展开时点击服务商 Select 行先收起键盘（`mInputShown=false`）再弹出选项层
  - [x] 无崩溃与 React Native / JS 错误日志；验收未保存任何配置，当前生效模型保持 `deepseek-v4.1-flash-eco`
  - [ ] 未覆盖：iOS 横屏对应交互；真实凭据下的模型保存与刷新链路（本次未改用户配置）

# Node 平台收敛与 NativePorts

## 阶段 1：端口注册表与注入

- [x] `host/src/ports/mod.rs` 一次组装 ports 对象（7 端口 + fetch/websocket + compat）
- [x] `engine.rs` 单次调用 `ports::install`，向 `openBusinessRuntime` 追加第 5 个参数
- [x] 新增 `quickjs-host/native-ports.ts`，adapter 删除 9 处 `declare const __lulu_*`
- [x] 临时双发布旧全局（规范变更于 65d46f8 删除，旧全局仅存在于阶段 1 提交 09209d3）
- [x] 验收：`pnpm --filter @lulu/mobile typecheck`（通过）、`test:host`（46 + 5 通过）、`test:business`（248 通过）；真机横屏启动验收见阶段 4

## 阶段 2：端口载荷 JS 值

- [x] `host/src/ports/value.rs`：`json_to_js` + `text` + `encode` + `decode` + 单测
- [x] schedule 端口与 adapter（65d46f8）
- [x] motion 端口与 adapter（abac285）
- [x] lanRoom 端口与 adapter（b0a25c0）
- [x] deviceCamera 端口与 adapter（b568ea6）
- [x] xiaomiCamera 端口与 adapter（1522c4a）
- [x] audio 端口与 adapter（3a56449）
- [x] miotLogin 端口与 adapter（065536f）
- [x] 新增 `test/native-ports.test.ts`（6 例：缺失端口、命令映射与事件解码）
- [x] 验收：typecheck / test:host（49 + 5）/ test:business（248）/ native-ports（6）通过；相机帧 `jpeg` 仍以 `TypedArray<u8>` 直接挂载，仅元数据走 `json_to_js`，与原 `json_parse` 同为一次序列化+构造

## 阶段 3：node-compat 协议类型化

- [x] `src/host/contract.ts`（CompatOp 的 args/result 映射，覆盖 fs/sqlite/segment/uuid/crc32/shell/codemode 与异步载荷）
- [x] `src/host/client.ts`：`call<K extends CompatOp>()`、`shellAsync`/`codemodeAsync`、结构化错误与全局声明；删除 `src/bridge.ts`
- [x] fs / sqlite / child_process / process / segment / codemode shim 迁移（无手写 `JSON.parse` 与动态 op 字符串）
- [x] Rust `Bridge` 统一错误 `{error:{stage,code,reason}}`，`Bridge::call` 边界 code 分类与表驱动测试（2 例新增）
- [x] 异步 `shell.*` / `codemode.*` 继续 `begin/wait`，返回同一错误形状；移动宿主 `compat_host` 以 `HostError` 抛出 stage/code
- [x] 验收：`pnpm --filter @lulu/node-compat test`（全部 14 套件 + durable/deadline）、`test:rust`（10 通过）、`test:exports`、移动端 `typecheck` 通过

## 阶段 4：目录与文档

- [x] `packages/node-compat/src/{host,node,web,vendor,build}` 目录拆分，7 个 bundler plugin 仅移动并保留 importer 规则（0f2f64e）
- [x] `packages/node-compat/README.md` 三档 API 表（supported / partial / rejected + 实现方），并按实际实现校准 fs/sqlite/yaml/vendor 桩描述
- [x] `packages/node-compat/PINS.md`（Pi / zod / codemode 固定版本与对应插件）
- [x] `apps/mobile/scripts/check-boundaries.ts` 加入 `quality.yml`；扫描 `.ts/.tsx/.mts/.cts/.js/.jsx/.mjs/.cjs`
- [x] `docs/arch/index.html` 增加「Node 平台子集」与「NativePorts」说明/图示，并同步 `architecture.js` 描述
- [x] 独立 review（2026-12-16）及修复：恢复 xiaomi 相机异步命令的 `camera_*` 错误码（`value::encode_with` + 宿主单测）；修正过期路径与 README/架构图表述；补回 vendor shim 的 `./shims/*` 显式导出映射与 `check-exports` 探针
- [x] 全量验收：`pnpm typecheck`、包构建、CI 对应测试（mobile 248 business / 6 ports / 9 face / 16 plugins / 9 ui / host 49+5、node-compat 全 14 套件 + 10 Rust + exports）通过
- [x] 真机横屏运行时验收（2026-12-16，Android 真机 `24129PN74C` / Android 17 / arm64，serial `931024f`，Release APK）：启动首页 + 语音 / 相机 / 定时 / 无模型 Agent 路径已跑通，明细与受限项如下
  - [x] 冷启横屏首页（2670×1200，COLD 约 133 ms）：`lulu-face`、时间日期、`I'm here / Just say it`、`connection-settings`、`compose` 正常渲染
  - [x] 七个管理空间进入与返回/落地：Models → `Model`、Voice → `voice-status`、Home → `home-tab-devices`、Tasks → `task-list`、Schedules → `schedule-tab-rules`、Plugins → `plugin-catalog`、Settings → `settings-appearance`
  - [x] 语音（audio 端口）：撤销麦克风权限后冷启 Voice 页显示 `voice-permission-notice`，点 `voice-request-permission` 弹系统弹窗并授权（`RECORD_AUDIO: granted=true`）；临时测试 Key 保存后进入 `Standby · Listening for Hey LULU / 嘿露露`，清除凭据后恢复 `Standby · Microphone off`；唤醒词文案固定
  - [x] 相机（deviceCamera 端口）：Plugins → Vision Person Tracker 显示 `Granted · Subscribers 0` / `idle`；打开校准显示前置相机实时预览（UI `1280 × 960`，logcat `CameraService: Start camera streaming for com.lulu.app`），`Capture portrait` 生成缩略图，`Close calibration` 后恢复 `idle`
  - [x] 定时（schedule 端口）：创建规则 `NativePortsSmoke` 保存成功（`Rules · 1`，logcat `AlarmManager` 调度及 `ScheduleKeepAliveService`），删除后 `Rules · 0` 且 `dumpsys alarm` 出现 `alarm_cancelled`；Quiet hours 默认窗口保存为 `23:00 – Next day 08:00`，删除后恢复 `No quiet windows yet`；UI 明确提示未授予 exact alarm 时长后台规则降级为 inexact alarm
  - [x] Agent 无模型路径：首页 compose 发送 `hello` 无崩溃，显示明确提示 `Configure a chat model in Connections first`
  - [x] 真实 LLM 对话与 Agent 工具执行（2026-12-16 补充，用户已在应用配置自定义 HTTPS 模型并设为当前模型）：首页自然语言指令调用 `manage_schedule` 创建规则成功，模型回报规则 ID `srule_441ba7bd-8d11-4791-a768-4681ad61cef2`（标题 `AcceptanceLLM`、提示词 `CheckLLM`）；Schedules 页显示 `AcceptanceLLM · 已启用`、`规则 · 1` 与下次运行 `12/16/2026, 8:49:30 PM`，`dumpsys alarm` 出现 `com.lulu.app.SCHEDULE_ALARM`（`RTC_WAKEUP`，`origWhen=2026-12-16 20:49:30.462`）。随后用自然语言指令取消，模型调用 `manage_schedule` 返回 `cancelled: true`，页面显示 `已取消` / `无后续触发`，有效 alarm 消失；UI 删除后恢复 `规则 · 0`
  - [x] 真实语音唤醒与对话（2026-12-16 补充，用户已在应用配置豆包实时语音）：以 TTS 音频经真机麦克风（Mac 扬声器播放）输入，`嘿露露` 与 `Hey LULU` 两个唤醒词均从 `本地待机 · 听 Hey LULU / 嘿露露` 唤醒进入 `聆听中…`；语音提问“你好，请用一句话介绍你自己。”后状态进入 `说话中…`，播放侧 `AudioTrack` 出现非零音频（`[fine] 5s ... maxAmplitude 7234`），Voice 页 `实时转写` 显示用户文本及回复“我是LULU，是能陪你聊天、查信息、处理各类小任务的智能助手。”；会话结束后回到本地待机
  - [ ] 需要真实账号的链路：小米视频/米家摄像头登录（当前无对应账号，未执行）
  - [ ] 官方 Maestro smoke：本机 Maestro 2.13.0 安装 driver APK 被 MIUI 拒绝（`INSTALL_FAILED_USER_RESTRICTED: Install canceled by user`），未跑通；上述验收使用手动 `adb` + `uiautomator` 等价覆盖

# 唤醒词语音入口与麦克风权限

- [x] KWS 关键词固定为 `Hey LULU` / `嘿露露`，清理“你好露露”模拟用例
- [x] 协议、命令校验、控制器、运行时移除手动 `start` / `restart` / `wake` 与 `wakeEnabled` 持久化
- [x] 有语音 Key 且位于桌宠主页/语音页时自动待机；会话结束、焦点恢复、配置保存与前台恢复自动重建待机
- [x] `microphonePermission` 快照同步；语音页权限提示、授权与系统设置入口；主页引导按 Key/权限切换并进入语音页
- [x] 移除语音页、主页 Dock 与插件舞台的手动 LIVE 开启入口，保留会话中结束/静音/打断与试听
- [x] 下线语音页自定义 Speaker ID 输入，音色仅从内置预设选择；已保存的自定义 ID 仍按原值显示
- [x] 更新 i18n、`DESIGN.md` 与 `NSMicrophoneUsageDescription`
- [x] 取消授权后仅保留显式重试入口，不再自动重复弹窗；补齐 Controller 生命周期与主页引导/语音权限纯逻辑测试
- [x] 试听已解除麦克风权限依赖；live start 权限等待自动恢复；权限请求进行中禁止重复弹窗
- [x] 独立 review 修复：会话失败保留错误态、前台/空间切换不抢占 live 权限等待、离开待机刷新权限快照、语音页权限文案去重并补 Controller/纯逻辑测试
- [x] 二轮 review 加固：权限等待保护只依赖代际、仅在空闲/权限态错误时自动重建待机、主页引导仅豁免权限文案、iOS 权限挂起标记复位、补网络错误保留测试
- [x] `pnpm --filter @lulu/mobile typecheck`、`test:business`（248）、`test:ui`（9）、`cargo check --locked --manifest-path apps/mobile/host/Cargo.toml`、`node --import tsx packages/node-compat/test/verify-voice-runtime.ts`
- [ ] 重新构建 iOS/Android 原生包并在真机验证 KWS 仅 `Hey LULU` / `嘿露露` 触发、权限拒绝→系统设置开启→返回恢复及权限说明文案生效

# 全仓清理与重构

## Marketplace 安装链路去留

- [x] 决策 B：删除 `PluginHost` / `PluginController` 的 marketplace 安装编排，保留 `.lupkg` 验签与 crypto/manifest 单测
- [x] `pnpm typecheck`、`test:business`（234）、`test:plugins`（16）通过

## Home 设备生成文案 en-US

- [x] dashboard 字符串分类：生成状态/标签走 zh/en；识别正则、协议键、用户名称保持原样
- [x] 新增 `dashboard/text.ts` 的 `text(lang, zh, en)`
- [x] climate / cycle / vision 能力分支接收 lang，appliance-model 统一传入
- [x] 覆盖 statusBadge、conciseSubtitle、navSummary、温控/模式/风速、周期/扫地、视觉/安防、plug/media/pet/switch_gang
- [x] 新增 simulation en-US 断言；zh simulation 快照逐字一致
- [x] `home-devices`（15）、`test:business`（234）、`pnpm typecheck`

## ask_user_question 选项可选

- [x] 确认 selected 语义：协议无 option id，直接回传 `option.label`
- [x] UI 增加 selected 状态、checkbox 选项、44pt 热区并保留自定义输入
- [x] 抽取 buildQuestionAnswers，覆盖无选择 / 单选 / 多选 / selected+custom / 空问题
- [x] `pnpm typecheck`、`pnpm --filter @lulu/mobile test:business`（217）
- [x] iOS 模拟器（lulu-compact，横屏）检查弹窗滚动、多选提交、取消

## 第二轮：P0 / P1 / P2

- [x] P0-1 LAN 陪玩页脚本语法错误 + 语法解析测试
- [x] P0-2 Schedules 保存失败锁死表单
- [x] P0-3 横屏 Dock / Modal 安全区
- [x] P0-4 模型目录单一事实源 + 英文标签（448 → 84 行）
- [x] P0-5 business 层中文状态/错误文案（power-state、video-account）
- [x] P1-1 Home 命令与实体契约收敛（删除 app 侧重复命令、补实体字段、删除 controlByName）
- [x] P1-2 构建去重、scripts typecheck、CI package tests
- [x] P1-3 manifest 正则单一来源、node-compat 依赖与 fs/process 循环
- [x] P1-4 voice.level 独立 store（不再进入 startup snapshot）
- [x] P1-5 stage layout 缓存 / PanResponder 按需
- [x] P1-6 隐藏页门控、ModelsSpace 本地化缓存、TaskActivity memo
- [x] P2-1 appliance-model 按气候/循环/视觉分段提取（1042 → 318 行，新增 climate/cycle-model/vision-model）
- [x] P2-2 空 catch 统一为 `ignoreNativeCleanup(stage, error)`，保留原生清理错误
- [x] P2-3 死导出/无用 props/主题 token 清理、voice-status 纯函数拆出
- [x] P2-5 setFaceActive 瞬时失败降级为 notice，不再销毁 ready UI
- [x] P2-4 HomeSpace services 表单下沉（HomeServices）、HomeSpace 网格/Schedules 过滤 memo
- [x] P2-6 MIOT_REGIONS / HOME_SOURCE_IDS / HOME_MODES 单一来源；UI 不再 import `@lulu/home-assistant` 根入口
- [x] P2-7a capability broker 生命周期收敛（device-camera / device-motion / lan-room 共享 port 替换、清理与 terminal 判断；新增 characterization 测试）
- [ ] P2-7b voice notice queue 收敛（剩余，状态机耦合，建议单独批次）
- [ ] P2-8 测试组织 `.node.ts`/`.test.ts` 与超大 suite 拆分（剩余）

验收（2026-12-10）：`pnpm typecheck`、`test:business`（212）、`test:plugins`（16）、`test:face`（9）、`test:ui`（3）、`home-assistant`（79）、`home-devices`（14）、`lulu-runtime`、`node-compat`、`test:exports` 全通过；`pnpm --filter @lulu/mobile build` 成功；iOS `lulu-compact` 横屏首页实际加载。期间发现并修复一次 UI 白屏：UI 直接 import `@lulu/home-assistant` 根入口导致模块初始化失败，已将 `MIOT_REGIONS` 下沉到 `@lulu/contracts` 并重建验证。

---

# 第一轮

按四路只读审阅汇总的方案执行；纯重构，不改功能。

## A 组：机械清理（已完成）

- [x] A1 删除 11 个零引用导出（`HOME_VOICE_TOOLS`、`createLangfuseTracerFromEnv`、`HOME_LAYOUT_VAULT_KEY`、`XiaomiVideoLoginStep`、`VOICE_AUTONOMOUS_EXPRESSIONS`、`UndercoverEngineSnapshot`、`OAuthCallbackBridge`、`LanguagePreference`、`drawRobotFace`、`voiceProviderLabel`、`voicePresetForProvider`）
- [x] A2 删除 2 个死 i18n 键（`tasksAndActivity`、`home_execution_requires_verification`）
- [x] A3 合并/删除 5 个薄垫片（`business/messages.ts`、`shared/i18n/message.ts`、`HostFailure` 别名、`quickjs-host/client/index.ts`、`agent/agent-tasks.ts`）
- [x] A4 字面量收敛（`AppLocale` 55 处、`LANDSCAPE` 6 处、`TEXT.body`/`TEXT.sectionTitle`、`RefObject`）
- [x] A5 `ManagementShell` 的 6 组 visited 状态与 7 段 `Page` 包裹层
- [x] A6 语音家居控制参数复用 `controlHomeParameters`
- [x] A7 构建脚本收敛（`prepare-common.mts`、`dev-target.mts`、`elf-alignment.mjs`、`luluRuntimeSourcePlugin` 共用、Java/ObjC 清单改目录读取）
- [x] A8 CI 补 Rust job；host `audio` 模块按 `any(ios, android, test)` 门控

## A9 文档卫生（已完成，随文档提交）

- [x] `progress.md` 承载本轮长任务进度
- [x] `docs/README.md`、`docs/HANDBOOK.md`、`docs/plans/README.md` 三处链接改为「长任务进度」
- [x] 清理 `todo.md` 的空章节

## B 组：重复实现收敛

- [x] B1 gateway 回执工厂（`buildReceipt` / `rejectedReceipt`）
- [x] B2 staged error 统一构造（新增保留 message 的 `createBareStageError`）
- [x] B3 tool-failure 投影三合一（家居/语音/定时）
- [x] B4 schedule 入口 snake/camel 归一化
- [x] B5 `quickjs-host/controllers/home.ts` 24-case switch 改分发表
- [x] B6 `business/home/controller.ts` 就绪守卫收敛为 `assertReady()`
- [x] B7 Rust 三套 App 生命周期注册表 → `platform/app_epoch.rs`（真机横屏回归待做）
- [x] B8 Rust `format_backend_error` 两份 → `platform/error.rs`
- [x] B9 UiAction 副作用标记并入命令校验表
- [x] B10 `@lulu/node-compat` 包边界（声明依赖 + 导出 bundler）
- [x] B11 i18n 键归属归一 + `App.tsx.translate` 抽纯函数
- [x] B12 消息类型安全（`MessageKey` 收窄、内联前缀走 `formatMessage`）

## C 组：大文件拆分

- [x] C1 `lulu-runtime/src/agent/llm-providers.ts`（目录 / vault / 注册表）
- [x] C2 `business/schedule/tools.ts`（参数解析 / 两套执行器 / 工具声明）
- [x] C3 `lulu-runtime/src/storage/sqlite.ts`（schema / codec / recovery）
- [x] C4 `home-devices/src/device-aggregator.ts`（dashboard 子模块）
- [x] C5 `lulu-runtime/src/schedule/engine.ts`（helpers / settlement）
- [x] C6 `business/home/runtime.ts`（config / projection）
- [x] C7 `business/voice/live-session.ts`（指令与历史投影）
- [x] C8 `ui/App.tsx` 连接 effect（useStartupConnection + client-events）
- [x] C9 `ui/home/HomeConversation.tsx`（路径 / 样式 / 控件 / 面板 / 交互）

## 验收

每步：`pnpm typecheck` + `pnpm --filter @lulu/mobile test:business`；拆分前后加 `test:host`；Rust 生命周期改动做一次横屏真机回归。C 组以「现有测试零改动通过」为准。

### 模拟器验收（2026-12-10，iOS `lulu-compact` 667×375 横屏）

- [x] `pnpm dev:ios:simulator` 全链路：`prepare-ios`（业务 bundle、三个 Rust target 的 XCFramework、ObjC 清单目录枚举）、prebuild、pod install、Release xcodebuild 全部成功。
- [x] 首页横屏实际加载：时钟、状态区、LIVE 引导、底部输入槽与面部区域正常。
- [x] 前后台切换：启动系统设置将 LULU 压后台后切回，进程 PID 不变，首页正常恢复，系统日志确认进入前台，无崩溃。
- [x] 构建途中暴露并修复两处既有缺陷（与本次重构无关）：
  - `039c0f5` UI 可达路径的 `.js` 后缀导入在 Metro 下无法解析（B11 引入的 `translate.ts` 首当其冲）。
  - `e2ffd85` 启动读取 `voiceConversationId` 时被 Rust 凭据槽白名单拒绝。
- [ ] 未覆盖：真实语音 provider 链路与系统音频抢占/电话中断；Android 构建与 Java 清单枚举；`LooiAcceptance` XCTest 全量走查。这些留待真机或 Android 模拟器单独执行。


## CI/CD 补全（2026-12-25，无发布签名）

- [x] `.github/workflows/quality.yml`：保留 JS/Rust 门禁，新增 macOS `ios-check`（`x86_64-apple-ios` Rust 检查 + Swift/ObjC 语法检查）与 `android-check`（`aarch64-linux-android` Rust 检查 + Java 桥接 `javac`），补 sherpa/NDK 基础环境缓存
- [x] `.github/workflows/build.yml`：`master` / `v*` tag / 手动构建未签名 Android Release APK（`LULU_ANDROID_UNSIGNED=1`）与 iOS Simulator `.app`，上传 artifact；iOS 在 arm64 构建 runner 内生成 Xcode 验收工程并在新建临时模拟器运行两个干净容器冒烟 XCUITest；tag 成功后创建 GitHub Release 附产物与 `SHA256SUMS`
- [x] `expo-plugins/android-host.cjs` 支持 `LULU_ANDROID_UNSIGNED=1` 跳过 Release 签名配置（默认行为不变）；本地实跑 `dev:android:device --build-only` 产出 `app-release-unsigned.apk`（BUILD SUCCESSFUL，1m52s）
- [x] 远端验证（`9d4109f`）：`quality` 全绿（JS/Rust/Android/iOS compile check）；`build` 全绿——Android 未签名 APK（40.9MB）与 iOS Simulator zip（74.7MB）artifact 上传成功，arm64 runner 内 `LooiAcceptance` 两个冒烟用例 2/2 通过；`v*` tag 才触发的 Release job 按预期跳过
- [x] 本地验证：`typecheck`、`test:business` 248、Swift/ObjC 语法检查、`x86_64-apple-ios` cargo check、iOS 冒烟用例 `testWakeGuideDismissalPersistsAcrossRelaunch` + `testVoiceEndpointOverridePersistsAndClears`（新模拟器 2/2 通过）
- [x] 有意保留为手工：签名 iOS/Android 发布包、TestFlight/Play 上传、Android arm64 Maestro smoke、真机/性能测量
