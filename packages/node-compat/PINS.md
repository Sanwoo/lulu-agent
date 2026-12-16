# 固定版本与对应插件

`@lulu/node-compat` 的兼容规则按以下上游精确版本编写和验证。升级任一项时，必须重跑右侧的验证入口，并按新版本产物核对插件使用的文件路径、导出名与预lude 内容。

| 项目 | 固定版本 | 固定位置 | 对应插件与适配 | 验证入口 |
| --- | --- | --- | --- | --- |
| Pi 系列（`@earendil-works/pi-agent-core`、`pi-ai`、`pi-coding-agent`、`pi-schema`、`pi-durable`、`pi-codemode`、`chord`） | `1.8.0` | `pnpm-workspace.yaml` catalog | `build/pi-sdk-bundler.ts`、`build/pi-coding-bundler.ts`、`build/pi-catalog-bundler.ts`、`vendor/pi-durable-env.ts`、`vendor/chord-sqlite.ts` | `scripts/verify.ts`（`pi-agent-core`、`pi-ai`、`pi-durable`、`pi-coding-agent`、`pi-sdk`）、`scripts/audit.ts` 的 `AUDITED_PI_VERSION = "1.8.0"` |
| codemode（`@earendil-works/pi-codemode`） | `1.8.0` | `pnpm-workspace.yaml` catalog | `build/codemode-bundler.ts` 解析精确 `PRELUDE_SOURCE`；`vendor/codemode.ts`、`vendor/pi-codemode-native.ts` 复用上游 portable Remote 协议 | `scripts/verify.ts codemode`、`test/verify-codemode.ts` |
| zod | `4.6.7` | 由 Pi / Agents 上游传递依赖锁定在 `pnpm-lock.yaml` | `build/zod-bundler.ts` 删除 `v4/classic/external.js` 与 `v4/core/index.js` 的 `locales` 再导出；上游结构变化时构建直接报错 | `apps/mobile` 的 `build:runtime`（`zodLocalesPlugin` 校验匹配文件后精简打包） |
| QuickJS（`quickjs-jit`、`quickjs-jit-stdlib`） | `0.14.2` | `rust/Cargo.lock`、`rust/Cargo.toml` | `__lulu_native/{buffer,crypto,url,zlib}` 模块与 VM 基础能力；`build/native-modules.d.ts` 对应类型声明 | `cargo test --locked --manifest-path rust/Cargo.toml`、`scripts/verify.ts` |
| esbuild | `0.28.2` | `pnpm-workspace.yaml` catalog | 7 个 bundler 插件（`build/*-bundler.ts`、`build/bundler.ts`）的调用契约 | `scripts/verify.ts`、`scripts/audit.ts`、`scripts/check-exports.ts` |
