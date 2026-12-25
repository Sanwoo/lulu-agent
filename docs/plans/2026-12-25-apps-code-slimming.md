# apps/ 代码精简与性能优化

目标：在不改变功能、不弱化体验的前提下，逐文件审阅 `apps/mobile` 全部受版本控制的代码，收敛重复实现、删除无用代码、修复可验证的性能浪费，并由独立子 agent 验收每批改动。

## 覆盖范围

- 生产 TypeScript / JavaScript：`business/`、`quickjs-host/`、`shared/`、`ui/`、`scripts/`、`expo-plugins/`、根入口。
- 原生代码：`host/src/`、`host/native/`、`host/build*.rs`、`host/tests/`、`modules/`。
- 验收代码：`acceptance/`、`test/`。
- 不审阅：`generated/`、`ios/`、`android/`、`host/target/`、`node_modules/`、`assets/`、第三方 license 与 lockfile（构建产物/第三方依赖）。原生平台工程目录由 `prebuild` 生成，按规范不直接修改。

## 扫描批次

- [x] 批次 1：根入口、`expo-plugins/`、`scripts/`、`shared/`
- [x] 批次 2：`business/agent`、`business/home`、`business/github`、`business/memory`、`business/schedule`、通用模块
- [x] 批次 3：`business/plugins/core`、`business/plugins/builtin/codex`
- [x] 批次 4：`business/plugins/builtin/undercover`、`vision-person-tracker`
- [x] 批次 5：`business/voice`
- [x] 批次 6：`business/capabilities`、`business/application.ts`、`business/bootstrap.ts`
- [x] 批次 7：`quickjs-host/`
- [x] 批次 8：`ui/` 核心、首页、舞台、人脸
- [x] 批次 9：`ui/management/`
- [x] 批次 10：`host/` Rust 源码（`host/src/**`、`host/build*.rs`）
- [x] 批次 11：`host/native/`、`host/tests/`、`modules/`
- [x] 批次 12：`acceptance/`、`test/`
- [x] 批次 10–12 独立子 agent 验收 PASS（初检 FAIL 的 device_motion Android looper 竞态已恢复原 Mutex 方案并复核 PASS）

## 验证基线（2026-12-25）

- `pnpm --filter @lulu/mobile typecheck` 通过
- `test:ui` 24 通过，`test:plugins` 16 通过，`test:face` 9 通过，`test:business` 248 通过
- `check:boundaries` 通过
- 批次 10–12 验证：`cargo test --locked` 49+5 通过，`cargo check --target aarch64-apple-ios` 与 `aarch64-linux-android` 通过；`typecheck`、`test:business` 248、`test:ui` 24、`test:face` 9、`test:plugins` 16、`test:ports` 6、`check:boundaries`、`git diff --check` 通过；ObjC `clang -fsyntax-only`、Swift `swiftc -parse` 通过；Java 无本地 JDK 仅人工逐行复核

## 记录方式

每批改动后在 `progress.md` 记录：审阅文件、发现的冗余/性能点、实际改动与行数变化、测试证据、独立验收结论。未改动文件也记录评估结论，确保逐文件覆盖。
