# 当前待办

## 设置体验优化验收

- [x] iOS 模拟器横屏实跑（宽屏 956×440、紧凑 568×320）已由验收子 agent 覆盖设置单页总览、模型/语音/定时/插件/家居高级流程、首页配置模型 CTA、Toggle 44pt 热区与导航轨 68pt 标签。
- [ ] Android 横屏实包复验（本机无 `adb`/设备）：同上流程与 `home-service-account` / `home-service-sources` 新分区。
- [ ] 验收脚本同步记录：家居 `home-service-video` 已合并到 `home-service-account`，`home-service-sources` 改为「连接状态与高级」；设置页 `settings-appearance` / `settings-language` / `settings-task-approval` 保留为单页包裹节点；导航轨宽为 68pt。
- [ ] 待补运行时路径：系统权限失败回调实际渲染、VoiceSpace 慢接口连点并发、真实凭据链路（GitHub/模型/语音/家居）与其余 iOS 全量验收脚本用例。

## 语音唤醒固定与麦克风权限

- [ ] 重新构建 iOS/Android 原生包并在真机验证：仅 `Hey LULU` / `嘿露露` 触发本地唤醒；麦克风权限拒绝 → 系统设置开启 → 返回自动恢复本地待机；iOS 麦克风权限说明文案生效。

## Expo / React Native 迁移

- [ ] 当前 `.env` 只有 `ANDROID_HOME`、`ANDROID_NDK_HOME`、`JAVA_HOME`，真实模型、语音、家居 OAuth 与摄像头链路没有可用授权凭据；先完成可在本机验证的宿主、UI、构建和协议回放。
- [ ] 家居基线两个用例依赖本地 HA 设备数据，隔离工作树读取 `data/home-assistant/.storage/core.area_registry` 返回 `ENOENT`。需要授权的隔离数据副本补跑。
- [ ] 验证修复后的 PRoot 在 Android arm64 实际安装包中执行 Shell，并取独立回执。初次横屏 Release 已安装。
  - [x] `lulu-alpine-rootfs.bin` 保留了原始 gzip，当前横屏安装包的 App 自带 guest 实测输出 Codex CLI `0.167.2`。
  - [ ] 在 iOS 相同产物首轮出现 `ERR_SHELL_CLEANUP`，独立重跑返回版本成功。复验输出增强后的原 launch stage、存活和僵尸进程计数，以及取消与回收。
- [ ] 移动 Fetch 已改回 iOS NSURLSession 和 Android HttpURLConnection，待用系统代理和证书环境复验首块、背压和取消。实际 Pi 上传路径使用 JSON 和 OAuth 表单，待核实公共 Fetch 流式上传的其余调用方。WSS 保留语音和全局构造器不同的信任策略，待双端认证回放。
- [ ] 补齐 Shell 事件重订阅、历史回执、真正的 RN 桥重建和原生前后台生命周期证据。
  - [x] iOS 实装包任务页核对 iSH 独立 stdout、stderr、Unicode 尾部与退出码 7。
  - [x] iOS iSH 正在执行后从首页停止。对应 SQLite 记录确认原生运行时退出，未产生迟到写入。
  - [x] iOS 实包重验 codemode 内嵌 iSH Bash 取消和归档。原生进程退出确认，SQLite 保留 `SIGTERM` 及取消前原始 stdout。
- [ ] 在已配置凭据的模拟器上验证三种 Voice provider 的 WebSocket、真实采集、KWS 与播放（采集走 Mac 麦克风）。两端横屏已验证配置入口和协议回放。
  - [x] Android 隔离实包恢复 WebSocket 握手路径和文本发送，实际 OpenAI 试听回到 KWS 待机。
- [ ] 在 Android 横屏复验 Settings、Schedules、Home。iOS 已完成勿扰、演示设备和外观跨重启的阶段性验收。补上锁屏通知点击、米家 OAuth 实际回调与 HA 多源数据。
  - [x] Android 冷启保留显式设置，同时验证实际系统浅深主题和减少动态效果。
  - [x] Dock 删除前历史：R18 最终 Release 复验 8 个管理空间和实际子页；Settings 横滚/正文滚动/审批选择跨页及重开保持，Home 详情跨 Tasks 往返保持，Schedules 列表/详情/原生删除 Alert/必填错误/失败回执通过。
  - [x] Android 最终 Release 复验 Schedules 的规则/Quiet hours 滚动返回、表单、IME、取消、保存与删除；独立审阅指出的日志时间边界与 `actual_level` 问题已处理。R18 已补 Settings/Home 核心，锁屏通知、米家 OAuth 与 HA 多源仍待外部条件。
  - [ ] 在 Android 隔离家居演示验证 Bento 拖动换序、尺寸调整与持久化，及连续开关和滑杆回执。
    - [x] 书房台灯实际换列、调整两维并冷重开保持，书房吸顶灯详情确认亮度和 5000 K 预设回执。
  - [ ] 实包复验灯、空调、摄像头和其他冻结卡片快捷操作。
- [ ] 复验 Android 窄横屏问答弹窗通过实际系统键盘提交。首页 compose、长按系统文字菜单与调度表单已在 568×320 复验；弹窗本身仍缺一条实际 `ask_user` 任务。
- [ ] 扩展 iOS SE 紧凑横屏验收，逐一进入七个管理空间的实际子页并返回，验证正文滚动、弹层退出、键盘焦点和 toast/失败反馈。
  - [x] 修复关闭/重开管理区后横向导航滚动位置丢失；667×375 新构建 XCTest 保持 nav-settings 原位置。
  - [x] Dock 删除前历史：`217f88a` 已逐一打开八个空间及 Home、Tasks、Schedules、Plugins 实际子页，验证返回、跨空间草稿与滚动保留、Toast/失败回执和安全区；1 项通过、0 失败。
  - [x] Dock 删除前历史：`18822eb` 在当前紧凑 iOS Release 上重放同一八空间流程，1 项 Success、0 失败、189.216 秒；当前原始结果、活动记录与截图已写入仓库，见 `M4-IOS-COMPACT-EIGHT-SPACES-NESTED-FEEDBACK-R2-20261130`。
  - [x] 在 `217f88a` 的 iOS SE 667×375 横屏补做弹窗退出后的焦点恢复：必填错误完整可读，取消表单和原生删除 Alert 后控件仍可命中、行位置不变，再次编辑可继续输入。见 `M4-IOS-COMPACT-NESTED-FOCUS-ALERT-DISMISSAL`。
  - [x] `217f88a` 的 iOS SE 实包已读回语音任务关联、失败上下文、取消/SIGTERM、Unicode 双流、工具失败、产物路径/大小/SHA-256 与分页保留。见 `M4-IOS-AGENT-RECORDS`。
- [ ] 复验 iOS Pi 连接失败的原生证书原因。Android 已核对首页、任务回执和冷重开的归档，Pi 原重试判据保持。
- [ ] 用双端横屏包复验模型配置的独立手动选择入口；Android 真机已通过（2026-12-17），iOS 待验。
- [x] 修正 iOS `compact-actual-task-plugin` 验收驱动的视口定位和插件返回按钮歧义；`18822eb` 当前包 1 项 Success、0 失败，实际任务行滚动打开、三 tab 和三插件详情返回通过。
- [ ] 为任务详情补失败、取消、Unicode stdout/stderr、工具回执、产物内容和语音回放关联。lulu-compact 现有 9 条真实 `runtime_tasks`（2026-12-17 生成）且 `testCompactActualTaskAndPluginSubpages` 已通过；宽屏模拟器任务库仍为空，其余关联证据待补。
- [ ] 为插件详情补启停、搜索、依赖排序、认证、配置与权限状态的剩余实包检查。共享宿主和 RN 适配器的依赖启停、迁移、双通道 AI、资源清理与错误隔离已通过，见 `M4-R5-PLUGIN-LIFECYCLE-HOST-20261130`；R9 已通过双端实际 UI 的渲染错误隔离。

## MOSS-Live

- [ ] 定位间歇性 TLS 握手断开：系统解析路径曾返回 curl 35，随后相同 IP 与 CDN 地址均成功到达 WebSocket 鉴权阶段；复现时关联 mihomo 路由与连接日志。

## Codex Cloud 插件

- [ ] 确认新版环境详情的仓库和分支字段，显示实际分支。环境选择目录返回名称和配置 ID。
- [ ] 用 Codex app-server 的 `account/read(refreshToken: true)` 处理目录的过期凭据，复用 CLI 自己的 OAuth 刷新。直接读取返回 401 时，设置页提供重新登录入口。

- [ ] 在 App 内通过 `codex_exec` 委派创建／配置环境，再通过 `codex_cloud` 在该环境启动任务，核对真实受理回执；按实际执行结果处理缺少的能力或访问条件，不将单独实现环境管理 API 作为前置条件。
- [ ] 让 Cloud 封装支持新版环境的会话创建、任务提交与结果查询。同账号的新版目录已返回 `video2rig`。上游 `0.172.0-alpha.1` 的实验性终端交互入口已接入已发布环境，`0.170.0` 和该预发布版的非交互 `cloud exec` 均仍查询旧目录。见 [Cloud 兼容性调研](docs/plans/README.md#插件系统与-codex-cloud)。
- [ ] 处理 Codex EXEC 默认 sandbox 策略：App Linux 的 PR_SET_PDEATHSIG／getppid 修复及四组回归已通过，CLI 在 App Linux 隔离边界内实际执行 pwd 成功；默认 workspace-write 依赖当前 guest 未提供的 bubblewrap。
- [ ] 定位 iSH 中 vendored OpenSSL 的记录解密错误：reqwest 0.12.28／native-tls 0.2.14 返回 `0A000119 decryption failed or bad record mac`，X509VerifyResult=ok；同一进程的 rustls 路径成功。Codex 当前已固定使用验证通过的 rustls 路径。

## 语音过早接话与重复收音

- [ ] 在原生 `VoiceAudio` 选择并接入厂商无关的 AEC；优先比较 AEC3 / Sonora 与 LocalVQE 仅去回声模型，统一播放参考和采集时钟。
  - iOS 已调用 `setVoiceProcessingEnabled(true)` 并读回启用状态，mixer 输出与输入 tap 共用处理格式；iPhone 16e／iOS 26.3 模拟器的真实采播与 KWS／会话切换探针通过。用户所报现象发生于该模拟器，当前使用 Mac 内置麦克风与扬声器；外放回声抑制与自然插话无法在模拟器实听验收。
  - Android 三项核查：实际使用 AAudio，输入已请求 `VOICE_COMMUNICATION`、输出已请求语音通信用途；未分配／读取音频会话 ID，未创建 AEC 或读取 `getEnabled()`，状态回执也无 AEC 字段。实际 input preset、AEC 绑定与启用返回值、采播设备及系统效果链未核对；自定义 AAudio 播放和 16k／24k 采样率差异本身不能证明参考失配。
- [ ] 核验用户提供的 `/Users/bugyaluwang/Downloads/aec.model`（100076 字节、SAMI 标识）与独立 SAMICore 运行库的兼容性，确认双路 PCM 推理接口、运行库获取与离线授权；音频处理结果继续交给现有 OpenAI／豆包 Realtime API。

## Voice Agent 只读工具与自然委派

- [ ] 历史对话追问会触发额外的 `web_search`。本地链路已能独立展示历史输入、搜索动作与最终回答；要判断额外调用是否合理，需要真实 OpenAI Responses 请求记录（Langfuse trace）对照前轮输入与搜索查询，当前没有可用请求样本。

## 语音配置与同页调试

实施依据：[语音配置与同页调试计划](docs/plans/README.md#语音配置与同页调试)。

## 米家摄像头取流

三台摄像头的社区协议直连均已取得真实可解码视频，云 HLS 路线已放弃。接入按用户确认的「实时预览 + Agent 按需取帧」设计，见 [原生接入方案](docs/plans/README.md#米家摄像头)。

- [ ] 新增 Pi 家居图片工具 `capture_home_camera`，返回真实 JPEG 图像块并带连接、设备、尺寸与时间元数据。真实视觉模型与图片处理后端尚未接通：`packages/node-compat/src/vendor/headless-coding.ts` 当前按上游契约返回 `{ok:false, message}`，见 [系统手册](docs/HANDBOOK.md#pi-运行时) 的「包体裁剪」。需要真实米家摄像头授权、在线设备和支持图片输入的模型 Key 才能验收。

## Agent 记忆与上下文管理

- [ ] MCP 首次浏览器登录的真实回跳验收：代码已注册 `installNativeOAuthCallbackAdapter`（`lulu://oauth/callback`）并以 `/mcp login <服务名>` 为入口，UI 用系统浏览器打开授权页、经 `oauth.callback` 命令送回宿主；已有令牌的保存与刷新已在真实 QuickJS 中验证。缺真实需要 OAuth 的 MCP 服务与授权账号，尚未在真机/模拟器走通完整深链。

## 中英双语接入

实现与验证见 [中英双语](docs/HANDBOOK.md#语音与双语)。

- [ ] 豆包英文专用音色 `en_female_jenny_uranus_bigtts` 在当前 `1.2.6.1` 模型与凭证下返回英文文本但零音频帧；如需提供英文专用音色，先核实适用的 S2S 音色 ID 并取得有声输出。

## LULU 专属机械音色

- [ ] 试听 `assets/voice/lulu-warm-mechanical-reference.wav` 后确定声线；在豆包音色设计或声音复刻中生成专属 Speaker ID，加入内置音色预设列表（`apps/mobile/ui/management/models/doubao-voices.ts`）后在 App「语音 → 音色」选择。自定义 Speaker ID 输入已下线。当前 `DOUBAO_API_KEY` 请求 Seed Audio 1.0 返回 `403 resource not granted`。

## iOS 模拟器语音回灌（2026-11-08）

- [ ] iPhone 16e 外放回录与自动休眠：助手「大厅的灯已关闭，状态已确认」之后又开启近似同文用户话轮，约 65 秒后才在会话关闭时收尾；核对原始 VAD／转写活动与计时恢复，处理 AEC 回录。12 秒阈值未变，聚合记录尚不能确定具体未终结的阶段。

## 自动语音唤醒 → 豆包 Realtime 对话

实施方案见 [语音唤醒实施方案](docs/plans/README.md#自动语音唤醒)。

- [ ] **首版稳健基线（喊 Hey LULU $\rightarrow$ 眼神/提示音就绪 $\rightarrow$ 开口多轮对话 + 12s 自动休眠）**
  - [x] 跨端原生库链接与模型资产打包管线：iOS 真机/模拟器静态链接、Android 三架构动态库注入和 16 KB 对齐、模型内嵌与沙盒释放。
  - [x] Rust 原生音频层：中英双语 KWS、专用推理线程、单流切换、就绪提示音与播放排空状态。
  - [x] `VoiceRuntime`：本地待机、Duplex 多轮与 12 秒静默自动休眠。
  - [x] 首屏和语音管理空间：固定唤醒词提示、状态文案、麦克风权限提示，以及有 Key 时按前后台/登录态自动进入或停止本地待机。
  - [ ] 用 Mac 麦克风在 iOS 模拟器分别说出 Hey LULU、嘿露露，记录唤醒准确率和误唤醒情况；Hey LULU 已验证命中并进入 LIVE 连接，嘿露露待测。
  - [ ] 用真实豆包 Duplex 凭证验证唤醒后的多轮播报、长句不误休眠与 12 秒静默回待机。阻塞在 Key：需在控制台 › API Key 管理 取 Key 并开通「豆包端到端实时语音大模型」，协议与端点已按官方全双工文档核对一致，握手被拒时回执会带 `45000010`／`X-Tt-Logid`。
  - [ ] 用真实 OpenAI Realtime 凭证验证多轮、打断播放进度、工具续说与 Langfuse 中的完整 Voice → Agent Trace；当前已覆盖协议、运行时和追踪集成测试。
  - [x] Android API 34 模拟器首次麦克风授权、KWS 加载、单流切换与提示音探针通过；三 ABI APK 已构建并通过 16 KB 对齐验证。

## 移动端后续功能

- [ ] MIoT 真实设备回读与 Android 表单 POST 拦截：本地已覆盖回调路径、307/POST 策略断言与子资源请求分类，`shouldInterceptRequest` 的运行期行为只能在真实 Android 包与账号上核对。
- [ ] Pi 预编译扩展与深链 OAuth 的手机宿主验证；完整桌面 SDK 根入口的兼容问题见既有兼容层记录。

## 模型服务认证与订阅接入（2026-11-07 调研）

- [ ] ChatGPT 正式 plan usage：核验项目发行形态，手机系统浏览器 + 127.0.0.1 回调、OIDC 身份验证、注册复用、账号目录与 Responses 工具流。
- [ ] MiniMax M Plan：确认自有 App OAuth client 接入规则、国内/国际域名与个人交互用途；验证设备码登录和刷新。
- [ ] 小米 MiMo：先接按量 API 预设；第三方免 Key 授权与 Token Plan 对机器人场景的适用性待确认，不复用米家授权。
- [ ] 新增模型预设已接入目录、注册表与手动模型 ID 保存：DeepSeek、Qwen Token Plan（国内/个人）、百炼按量、火山普通/Coding/Agent Plan、硅基流动、OpenRouter、腾讯混元、百度千帆。真实 Key 下的模型发现、额度耗尽表现与平台端超额设置需用实际账号核验，不能用目录测试替代。
- [ ] Kimi 会员 Key/OAuth 的自有客户端身份与个人交互范围、GLM 标准 API 明确避开 Pi 默认 Coding Plan endpoint、Qwen 新订阅第三方资格均需实际账号与授权页核验。

## 语音配置页模拟器 E2E 问题（2026-11-13）

- [ ] 听音复核切换音色后的实际听感与快速重播叠音；本轮已完成真实云端音频返回、UI 收尾及豆包连续五轮验收，未采集扬声器录音。

## 语音预览素材

- [ ] `apps/mobile/assets/moss-preview-greeting.pcm` 当前是 MOSS 官方试听音（16 kHz 单声道 PCM16，2.22 s / 35,520 samples，rms 4060，peak 17198）。它不是装饰素材，而是功能输入：MOSS 在 `turnSemantics.previewInput === "prerecorded"`（`packages/lulu-runtime/src/voice/realtime-protocol.ts:469`）时要求客户端提供一段预录 PCM，`apps/mobile/business/voice/live-session.ts:448` 读入后按 640 字节分片上送。换成人声需要真实录音，不能由代码生成；上线前应换成自家录音，并把来源与授权写进 `docs/`。

## Android 冷启动（2026-12-07 首次安装）

- [ ] debug 包冷启动的 `host.request.send / Business host has not been started` 需在 debug dev client 上复跑确认。Release 包两次 `force-stop` 冷启动均为 0 次该错误，且首次命令已串在 `startHost()` 之后；当前只剩 debug 路径未复验。
