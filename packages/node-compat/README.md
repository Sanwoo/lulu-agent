# @lulu/node-compat

Lulu 所用 QuickJS 的独立兼容包与验证宿主。实际 Pi 1.8.0 programmatic SDK 七工具、Durable 与本机隔离 codemode 已通过。当前提供经过测试的 Node API 子集，并已接入 `apps/mobile` 的手机业务运行时；宿主接线与数据归属见 [运行时说明](../../docs/HANDBOOK.md#手机运行时)。

```sh
pnpm install --frozen-lockfile
pnpm --filter @lulu/node-compat build
pnpm --filter @lulu/node-compat test
pnpm --filter @lulu/node-compat test:rust
pnpm --filter @lulu/node-compat exec tsx scripts/check-exports.ts
```

`check-exports.ts` 同时验证两条解析路径：`package` 走 `package.json#exports` 指向的 `dist/`（发布形状），`source` 走 `src/`（手机宿主实际打包的路径）。只验一条会漏掉另一条的问题——典型情况是 `dist/` 落后于 `src/` 时，单看包名会拿旧产物报出一个已经修过的结果。改动 `src/` 之后要先 `pnpm build`，否则 `package` 仍停在旧产物上。

## 稳定 API 子集

状态分三档：`supported` 为业务可依赖的稳定子集；`partial` 仅在表中列出的语义与限额内可用；`rejected` 显式拒绝（构建失败或抛出 `ERR_NOT_SUPPORTED`），不做静默降级。实现方分为 Rust bridge（`Bridge` 同步/异步协议）、QuickJS stdlib（`quickjs-jit-stdlib` 原生模块）与 pure JS（本包 TypeScript 垫片）。

| 状态 | API | 实现方 | 说明 |
| --- | --- | --- | --- |
| supported | `node:fs` 同步接口（读写、`appendFileSync`、`stat`/`lstat`/`fstat`、`utimes`、`mkdir`、`readdir`、`rm`、`rename`、`copyFile`、`realpath`、`openSync`/`readSync`/`writeFileSync(fd, ...)`/`closeSync`、`watch`、`mkdtempSync`） | Rust bridge（`fs.*`）+ pure JS 包装 | 路径限定在沙箱根内；`watch` 使用宿主 `notify`，`fs.watch.poll` 轮询交付事件 |
| supported | `node:sqlite` 的 `DatabaseSync` / `StatementSync`（`exec`、`prepare`、`run`、`get`、`all`、`iterate`） | Rust bridge（`sqlite.*`，内置 rusqlite）+ pure JS 包装 | 数据库文件位于私有 `sqlite/` 根，JS 不能经 `node:fs` 读取 |
| supported | `node:child_process` 同步接口（`spawnSync`、`execSync`、`execFileSync`）与异步 `spawn`/`exec`/`execFile` | Rust bridge（内置 shell 子集）+ 宿主 `ShellRunner` | 异步 `spawn` 经 `begin/wait` 票据执行，流式 chunk 经 `shell.drain` 拉取 |
| supported | `node:buffer`、`node:crypto`、`node:url` | QuickJS stdlib（`__lulu_native/*`） | 直接复用 VM 自带模块导出 |
| supported | `node:zlib` 同步 deflate/inflate/gzip/gunzip/brotli 与 `crc32` | QuickJS stdlib（压缩）+ Rust bridge（`crc32`） | 只有同步一次性接口 |
| supported | `node:path`（POSIX）、`node:events`、`node:assert`、`node:os`（虚拟沙箱常量）、`node:perf_hooks`、`node:timers/promises`、`node:string_decoder`、`node:process` | pure JS | `node:process` 的 `chdir` 经 Rust bridge `fs.stat` 校验目录 |
| supported | `Intl.Segmenter`（grapheme / word / sentence，locale `und`） | Rust bridge（`segment`，ICU）+ pure JS 包装 | 其他 locale 明确抛 `RangeError` |
| supported | 全局 polyfill：`structuredClone`、`TextEncoder`/`TextDecoder`、`AbortSignal.any`、`atob`/`btoa`、`performance`、`queueMicrotask` | pure JS | 仅实现公开的原型与数据克隆语义，transfer 显式拒绝 |
| partial | `node:fs/promises`（`readFile`、`writeFile`、`stat`、`mkdir`、`readdir`、`rm`、`rename`、`copyFile`、`realpath`、`open`、`mkdtemp`、`opendir` 等） | Rust bridge + pure JS 异步包装 | 异步包装底层仍在调用线程执行同步原生 I/O；文件句柄 `write` 仅支持 `a` 模式 |
| partial | `node:child_process` 异步与 shell 语义 | Rust bridge + 宿主 `ShellRunner` | 支持有限管道、重定向、与或、变量、子命令与内置命令；不支持任意 Bash、后台作业、brace expansion、交互式 stdin/TTY 与任意系统进程；`spawn` 输出在执行完成后交付，取消为合作式 |
| partial | `node:sqlite` 语义与上限 | Rust bridge + pure JS 包装 | 同步接口；单操作约 1s、结果 10,000 行 / 16 MiB、连接 32 个；仅 `path`/`timeout` 生效，`readOnly` 显式拒绝；不支持备份与 BigInt 结果模式 |
| partial | `node:stream`、`node:stream/promises`、`node:stream/web` | pure JS + QuickJS stdlib（web streams） | 提供 `Readable`/`Writable`/`PassThrough`、`pipeline`、`finished`；不是完整 Node stream 生态 |
| partial | `node:readline`、`node:util` | pure JS | `readline` 只支持从流异步迭代行；`util` 提供 `promisify`/`callbackify`/`inherits`/`deprecate`/`inspect`/`format`/`types`，不提供 `parseArgs` |
| partial | `node:http` | pure JS | 仅提供 `Server` 生命周期桩（`listen`/`address`/`close`）供 SDK 构造路径使用，不开放 sockets 或真实 HTTP 服务 |
| partial | Pi 前端兼容：`yaml` frontmatter、`mobile-oauth`、`pi-durable-env`、`chord-sqlite`、`codemode` | pure JS + 上游 Pi / Chord + Rust bridge | `yaml` 仅支持 Pi frontmatter 子集（扁平与一层嵌套映射、标量 flow sequence、块标量），其余构造抛错；`mobile-oauth` 需宿主注册深链适配器；codemode 每 VM 默认堆 32 MiB、最多 4 个 VM、输入帧 4 MiB |
| rejected | 未列入别名的 Node 内置模块（`net`、`tls`、`http2`、`dns`、`worker_threads`、`vm`、`cluster` 等） | 构建期拒绝 | `nodeCompatPlugin()` 直接报错并指出来源 importer，不用空桩替代 |
| rejected | 运行时 `require` / `require.resolve`（`node:module`） | pure JS 抛出 `ERR_NOT_SUPPORTED` | 依赖必须在构建期预打包；扩展只能通过预编译注册 |
| rejected | `node:fs` 的 `chmod`、`globSync`、`watchFile`、非本地 file URL、可执行权限探测、数字 open flag（除 `O_RDONLY \| O_NOFOLLOW`） | pure JS / Rust bridge 拒绝 | 抛出 `ERR_NOT_SUPPORTED` 或 `EINVAL`/`EACCES` |
| rejected | `node:sqlite` 只读连接、`setReadBigInts(true)` 与超出安全整数范围的 bigint | pure JS / Rust bridge 拒绝 | 抛 `ERR_NOT_SUPPORTED` |
| rejected | `node:tty` 读写流、`node:util.parseArgs` | pure JS 抛出 `ERR_NOT_SUPPORTED` | 沙箱没有 TTY |
| rejected | Pi / 桌面专属设施：图片处理与 Photon WASM、Google 原生 Gemini provider、HTTP 代理设置、semver 包更新检查、TTY 渲染器、Agents 文本 Runner、运行时 jiti | pure JS 显式拒绝（`vendor/*` 桩） | 内部可达路径由对应 bundler 插件重定向；不可用操作调用时抛 `ERR_NOT_SUPPORTED`；保形用渲染器为空实现，`headless-coding.processImage` 按上游契约返回 `{ok:false, message}`，`formatDimensionNote` 返回 `undefined`，`pi-package-version.valid`/`validRange` 返回 `null`，无参数时 `applyHttpProxySettings` 为 no-op |


iOS 兼容库的交叉编译检查（macOS / Xcode）：

```sh
rustup target add aarch64-apple-ios-sim
cargo check --locked --manifest-path packages/node-compat/rust/Cargo.toml --target aarch64-apple-ios-sim --lib
```

这项只检查 Rust lib 能否交叉编译，不构成 Lulu App 链接或运行验收。移动目标启用 bindgen 生成固定 VM 缺失的 bindings；Android ARM64 已完成编译并在 API 34 ARM64 模拟器执行通过，32 位 ABI 尚未执行。

需要 Rust/Cargo 和本机 C 编译器；Cargo.lock 固定 `quickjs-jit = 0.14.2`，SQLite 编译进宿主。`test` 使用 Node/esbuild 编译 bundle，再交给 Rust QuickJS 进程执行；不在 Node 中执行被测 bundle。另有真正 SIGKILL 后重启的 Durable 验证。

`.env` 配置 `LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL` 后运行：

```sh
pnpm --filter @lulu/node-compat verify:live
```

这会产生一次真实网关请求。runner 只收到这三个配置，临时凭据文件权限为 0600、结束即删除，网络限定同一 origin，禁止重定向。它的最小 Fetch 设施用于测试；移动产品应使用 Lulu 自带的网络对象。

单独重跑实际移动 SDK 与 codemode 验证：

```sh
pnpm --filter @lulu/node-compat verify:full-sdk
pnpm --filter @lulu/node-compat verify:codemode
```

`audit:transparent-sdk` 单独检查仅使用 Node 别名的桌面根 barrel，保留其真实失败状态；移动 SDK 模式显式选择真实 upstream programmatic exports，并适配桌面设施。它没有承诺桌面 CLI/TUI 能在手机中运行。

消费接口：

- `@lulu/node-compat`：`installNodeCompatGlobals()`、同步桥接、SQLite、Shell。
- `@lulu/node-compat/bundler`：`nodeCompatPlugin()` / `getNodeCompatAliases()`；同时处理裸模块与 `node:`，缺失模块直接构建失败。
- `stream/promises`、`node:stream/promises` 与 `stream.promises`：共享 `pipeline()`、`finished()`；对接本包 Readable / Writable / PassThrough 和文件流，支持 iterable 来源、异步生成器转换、函数终点、背压、AbortSignal、`end: false` 和完成监听清理。
- `@lulu/node-compat/pi-coding-bundler`：显式启用 Pi 1.8.0 headless 内部入口；只限 SessionManager 与七工具。关闭 TUI、图片处理和二进制下载；find/bash 使用注入 Operations，grep 使用 Rust 搜索。不能由此导出完整 SDK。
- `@lulu/node-compat/pi-sdk-bundler`：`piSdkPlugin()`，实际 createAgentSession / AgentSession / ModelRuntime / SettingsManager / SessionManager / DefaultResourceLoader 与 skills；组合 codemode、coding-tools 和 Node 插件使用。七个默认工具在真 QuickJS 执行；图片处理明确拒绝，扩展只接受预编译注册，OAuth 需宿主注册深链适配器，没有本机 TCP 回调。
- `@lulu/node-compat/codemode-bundler` / `adapters/codemode`：`codemodePlugin()` 解析精确 upstream PRELUDE_SOURCE；`createCodemodeSandbox()` 实现上游 portable Remote 协议，但每个 VM 都在本机 Rust 线程内，没有 Wasm 或外部服务。该 adapter 的虚拟 prelude 导入必须经过插件打包。
- `@lulu/node-compat/adapters/pi-durable-env`：`PiExecutionEnv`，复用上游文件契约并替换 Shell；`namespace` 必须在同一文件空间内保持一致。
- `@lulu/node-compat/adapters/chord-sqlite`：复用 Chord 的队列/事务封装，底层为本包 SQLite 垫片。

宿主可以在同版本 QuickJS `Ctx` 调用 Rust `node_compat::install(&ctx, app_data_root)`，或用 Lulu 原生 class 暴露 `Bridge::request/begin/wait/close`，通过 `@lulu/node-compat/native-host` 的 `installNativeCompat(host)` 安装相同协议。`apps/mobile` 已注册真实 class，业务 App 使用该桥接运行 Pi Agent；十组兼容测试在 Lulu hardened engine（256 MiB）及 iOS / Android ARM64 模拟器通过。`files/` 是文件能力根，`sqlite/` 是独立私有数据库目录，`/workspace`、`/home`、`/tmp` 是文件能力根内的虚拟目录。JS 不能借 `node:fs` 读取 SQLite 文件；数据库迁出/备份需由可信宿主完成。

文件上限 16 MiB、目录上限 10,000 条、文件句柄 256、数据库连接 32、watcher 32（每个原生队列 1,024 条，溢出显式失败）。SQLite 单操作约 1 秒、结果最多 10,000 行/16 MiB；Shell 默认 1 秒、最大 30 秒、输出 1 MiB，解析前限制结构字符，未知命令返回 127，未实现参数在操作前拒绝。Shell 支持有限的管道、重定向、与或、变量、子命令与常用内置命令，**不是任意 Bash、系统进程或 Git/Python/npm 环境**。spawn 输出目前在执行完成后交付，取消为合作式；阻塞文件系统 I/O 不具备硬实时抢占保证。

Codemode 同时最多 4 个 VM，默认堆 32 MiB、最大 64 MiB、栈 256 KiB；每次执行/继续最多 250ms 并有 interrupt 预算。桥接输入帧最多 4 MiB，4 个同步 admission permit，单 VM 待处理/乱序结果各 8 MiB，输出消息最多 4096 条/16 MiB；stop 有独立控制入场。确定性模式固定 seed / 虚拟 UTC 时钟，fingerprint 包含 VM/平台/prelude/适配实现及预算。不同 fingerprint 不保证跨平台 replay 一致。Intl.Segmenter 提供 ICU grapheme/word/sentence；当前 locale 为 und，其他 locale 明确拒绝。

未覆盖的 API 会拒绝，例如 `watchFile`、`statfs`、chmod、运行期 require、任意可执行文件与完整 Windows path 语义。异步 FS 包装当前仍在调用线程执行原生同步 I/O；桥接使用 JSON 拷贝，没有“零开销／零拷贝”承诺。native notify 已在 macOS runner、iOS 与 Android ARM64 模拟器原生 class 实测。验证入口见 [运行时说明验证入口](../../docs/HANDBOOK.md#pi-运行时)。
