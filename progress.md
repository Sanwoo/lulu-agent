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
