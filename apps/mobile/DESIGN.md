# Lulu 移动端设计规范 (Design System & UI Standards)

目标平台：原生 iOS 与 Android，仅支持横屏。表现层颜色与状态样式统一由 [`ui/theme.json`](ui/theme.json) 的语义 Token（设计令牌）驱动，圆角分级由 [`ui/radius.ts`](ui/radius.ts) 的 `RADIUS` 提供，动效时序由 [`ui/motion.ts`](ui/motion.ts) 提供。组件内严禁硬编码 Hex / RGBA 色值与 `borderRadius` 字面量。

---

## 1. 核心设计原则：双舞台体验对齐与 OLED 省电基底

Lulu 由 **前台桌宠主页（Frontstage Companion）** 与 **后台管理空间（Backstage Utility）** 两层组成，彻底摒弃高饱和霓虹青科幻 HUD（平视显示器）风格，统一采用温润、克制的低饱和器物语言：

1. **主页（桌宠陪伴页）常驻深色省电底**：
   - 作为长时间常亮运行的桌面伙伴，主页在**浅色（白天）与深色（夜间）模式下均保持深色基底**，兼顾 OLED 屏幕省电、防烧屏与隐藏物理屏幕黑框的无界感。
   - 白天与暗黑模式在主页上的差异，直接体现在**深色基底的深浅度**与**暖米色眼眸的色温/明度**上（白天清朗抗环境反光，夜间沉入纯黑零功耗并压低眩光）。
   - 整体语言是**器物哑光（Matte Object）**：眼睛像压印在深底上的一块哑光陶片，靠受光与收边交代体积，不靠发光。这条原则优先于任何局部的"提亮"需求。
2. **后台（管理设置页）采用明暗双主题工具界面**：
   - 后台承载 API Key 输入、OAuth 授权、家居连接与任务检视，遵循日常高频工具软件的阅读习惯：**白天（Light）采用方案 B「暖石日光（Warm Stone）」**，**暗黑（Dark）采用方案 A「中性锌灰（Neutral Zinc）」**。

---

## 2. 语义 Token 体系（`ui/theme.json`）

### 2.1 前台桌宠舞台专用 Token（`light` 与 `dark` 均为深色底）

| Token 名称 | Light（白天陪伴态 · 抗眩光深炭底） | Dark（暗黑陪伴态 · 纯黑 OLED 零功耗底） | 用途说明 |
| :--- | :--- | :--- | :--- |
| `stage-bg` | `#11100F` | `#040405` | 主页全屏基底色（夜间纯黑隐入屏幕黑边） |
| `stage-window-top` / `stage-window-mid` / `stage-window-bottom` | `#15120F` / `#0D0C0B` / `#07070A` | `#08080A` / `#040405` / `#010102` | 玻璃面径向渐变，比舞台底色更黑 |
| `stage-window-light` | `rgba(255,216,160,0.075)` | `rgba(255,216,160,0.055)` | 玻璃左上受光 |
| `face-bezel-hi` / `face-bezel-mid` / `face-bezel-lo` | `#857A6C` / `#47413A` / `#211E1B` | `#6A6156` / `#3A3530` / `#1C1A18` | 哑光金属环对角渐变：受光端 / 中段 / 背光端 |
| `face-bezel-edge` | `rgba(255,246,230,0.55)` | `rgba(245,232,210,0.42)` | 环外沿与内沿的倒角亮线 |
| `face-texture` | `rgba(255,248,238,0.028)` | `rgba(232,218,195,0.016)` | `92 × 50` 细密磨砂颗粒（像哑光喷砂表面） |
| `horizon-core` / `horizon-zero` | `rgba(251,245,232,0.10)` / `rgba(251,245,232,0)` | `rgba(232,218,195,0.06)` / `rgba(232,218,195,0)` | 舞台底部地平线柔光中心与透明外缘 |
| `eye-core` | `#E7DDC9`（暖米釉面受光面） | `#D3C4A9`（夜间降眩光釉面） | 眼体主体色与左上受光面；`warm` 材质色即取这两色 |
| `eye-edge` | `#B4A78D` | `#9A8B70` | 眼体右下暗角与柔边收口的暗部色 |
| `face-ivory-*` / `face-amber-*` / `face-sage-*` / `face-rose-*` / `face-mist-*` | 低饱和清朗亮米 / 琥珀 / 鼠尾草绿 / 柔粉 / 冰雾蓝 | 夜间柔和降眩光对应色阶 | 表情材质色与符号同色（`*-core` 实色，`*-edge` 暗部）；`face-rose-blush` 用于腮红 |
| `face-coral-core` / `face-coral-edge` | `#F3A497` / `#D9705F` | `#E9958A` / `#C56253` | 紧急警觉的材质色 |
| `face-mist-edge` | `#6FAFD6` | `#5E9CC4` | 听雨材质色暗部 |
| `stage-pill-bg` | `rgba(255,250,242,0.08)` | `rgba(255,248,236,0.05)` | 主页外围轻量胶囊底色 |
| `stage-pill-border` | `rgba(255,250,242,0.14)` | `rgba(255,248,236,0.10)` | 主页外围轻量胶囊边框 |
| `stage-pill-fg` | `#F7F1E6` | `#EAE0D0` | 主页胶囊主文字色 |
| `stage-muted` | `rgba(245,239,230,0.54)` | `rgba(234,227,213,0.56)` | 舞台次级提示与副标题文字色 |
| `stage-panel` | `#1B1917` | `#121215` | 舞台插件不透明哑光主面板底色（杜绝透底重影） |
| `stage-tile` | `#24211E` | `#1A1A1E` | 舞台面板内座位砖块与次级分组块底色 |

### 2.2 后台管理与通用控件 Token（方案 B 暖石日光 vs 方案 A 中性锌灰）

| Token 名称 | Light · 方案 B（Warm Stone 暖石日光） | Dark · 方案 A（Neutral Zinc 中性锌灰） | 用途说明 |
| :--- | :--- | :--- | :--- |
| `background` | `#F5F4F0` | `#111113` | 后台主工作区画布底色 |
| `sidebar` | `#EBE9E2` | `#161619` | 左侧极窄导航轨 / 竖屏底栏底色 |
| `card` | `#FFFFFF` | `#1B1B1F` | 顶栏与双栏工作卡片平面 |
| `popover` | `#FFFFFF` | `#202025` | `Dialog`、`Select`、`Menu` 浮层表面 |
| `muted` | `#EFECE6` | `#242429` | 未选中胶囊、内嵌代码块与次级填充 |
| `accent` | `#E6E3DB` | `#2E2E36` | 次级轮廓图标按钮与控件悬停Accent底色 |
| `border` / `input` | `#DFDDD5` | `#2C2C33` | `1px` 区域分割线与输入框边框 |
| `foreground` | `#18181B` | `#F4F4F5` | 一级标题与正文主色 |
| `muted-foreground` | `#5E5E66` | `#9CA3AF` | 字段标签、端点说明与次级文案 |
| `primary` | `#18181B` | `#F4F4F5` | 主提交按钮与激活胶囊填充色 |
| `ring` | `#18181B` | `#F4F4F5` | 键盘与输入聚焦环 |
| `verified` | `#16A34A` | `#22C55E` | 凭证就绪圆点、LIVE 通话激活态 |
| `warning` | `#D97706` | `#FBBF24` | 授权等待与限流提示 |
| `destructive` | `#DC2626` | `#F87171` | 停止任务、告警表情与危险确认动作 |

### 2.3 圆角分级（`ui/radius.ts`）

圆角不是颜色，不进 `theme.json`。全仓 48 处 `borderRadius` 曾散落 18 种取值，同一语义的卡片在不同文件里是 `14 / 15 / 16`。现按「这块面在界面里的角色」分六档，组件只引用 `RADIUS.<档位>`：

| 档位 | 值 | 用于 |
| :--- | ---: | :--- |
| `marker` | `2` | 仍是直角的小方块（停止图标、8×8 抓点） |
| `small` | `8` | 内嵌小块（代码块、诊断徽标） |
| `control` | `12` | 可点击控件（按钮、输入框、列表行） |
| `surface` | `16` | 卡片与预览面 |
| `panel` | `18` | 大面板、抽屉、设置卡片 |
| `pill` | `999` | 胶囊、圆点、头像环、细条 |

`pill` 写 `999` 而不是逐处算「宽度的一半」：React Native 把圆角夹到短边的一半，所以波形条、进度条、拖拽把手、头像环在尺寸变化时仍是完美的圆头或正圆，不需要跟着宽高一起改。细条仍然优先用 `pill`：`marker` 的 2 只在恰好 4px 厚时等于半厚（完整圆头），6px 的轨道用 `marker` 就只剩三分之一的圆头，会看起来像方角。

---

## 3. 前台桌宠主页规范（`ui/App.tsx` + `ui/face/RobotFace.tsx`）

### 3.1 圆形头部与器物哑光眼睛渲染纪律
- 单一原生 `Canvas` 在居中的 `620 × 340` 逻辑坐标系内绘制：背景 `92 × 50` 细密磨砂颗粒、底部地平线微光、圆形头部、双眼与符号。**没有嘴、没有眉毛、没有瞳孔或高光球**，情绪只由眼型、眼睑、视线、头部姿态与环光承担。
- **圆形头部**：中心 `(310, 170)`，外径 `160`，玻璃面半径 `146`（环宽 14，约外径的 9%）。头部外径与 `posture-geometry` 的首页换算、`360 × 330` 胶囊保持一致，改头只改玻璃面半径。
- **七层绘制，光向固定左上**：歪头时把渐变方向反向转回去，环才像真的在转。
  1. 金属环：左上 → 右下对角线性渐变 `face-bezel-hi → face-bezel-mid → face-bezel-lo`，不发光。
  2. 外沿倒角：同一条对角线上的 2px 亮边，左上最亮、右下消失；不画整圈描边。
  3. 环光：环正中一圈 5px 光导，颜色取当前材质色的 `core`，不透明度 = `glow × 模式系数`。
  4. 玻璃面：`stage-window-top → stage-window-mid → stage-window-bottom` 径向渐变，比舞台更黑。
  5. 环投在玻璃上的暗边：只压左上内沿一圈（`rgba(0,0,0,0.62)`，从 `0.86 × glassRadius` 起），不做成碗。
  6. 玻璃受光：左上一小片 `stage-window-light`，不外扩成光晕。
  7. 内沿倒角：右下内缘一条 1.6px 极淡亮线，交代环的内侧厚度。
- **竖向圆角眼**：锚点 `(244, 172)` / `(376, 172)`（间距 132），半宽 `30`、半高 `46`（眼宽 60 × 眼高 92）。轮廓是超椭圆（指数 `2.9`），曲率沿轮廓连续变化，没有直边；柔边由 4 层同形轮廓向内叠出，不画描边。在 `874 × 402` 上每只眼约 52pt 宽、80pt 高。
- **体积来自受光与收边，不来自发光**：眼体是左上受光、右下沉暗的径向渐变（材质色 `core → edge`），高光与暗角被轮廓裁切。不向外扩散光晕，也不使用贴边辉光。
- **九种眼型**：`pill` / `arc_up` / `arc_down` / `line` / `chevron` / `heart` / `star` / `spiral` / `dot`。`pill` 与 `dot` 参与眨眼（纵向压扁到 `0.06`，不透明度降到 `0.65`），其余眼型是明确的静态符号。
- **眼睑**：`top` / `bottom` 遮住眼高的比例，`angle` 绕眼心旋转；边缘是微弧而不是直线，直线会把眼睛切成像被咬掉一口的形状。左眼正值 = 内眼角更低（生气），右眼镜像取反。
- **眼睛夹紧**：视线（`±22 / ±14`）、转头（`±15` 视差）与表情位移叠加到极限时，按眼型真实外延（96 方向支撑函数采样）计算眼外缘到圆心距离，超过 `glassRadius − 6` 就沿径向把眼心拉回，二分求最小位移。
- **头部姿态**：`tilt`（绕圆心旋转）、`nod`（纵向位移）、`turn`（头部横移 ±7，眼睛额外 ±15 视差）；眼睛与外侧符号跟随姿态，贴眼符号与眼睛一起被玻璃面裁切。
- **环光三态**：`steady` 常亮、`pulse` 2.6s 呼吸、`sweep` 约 100° 弧 3.7s 一圈且尾部渐隐；另有 `flash` 快速明暗与 `voice` 说话包络（两个正弦相乘，不接音频电平）。
- **符号分两处**：贴眼符号（腮红、泪滴、眼镜、扫视拖尾等 9 种）允许进入玻璃面；外侧符号与道具锚在两个极坐标槽位 `ur`（`r 196, −44°`）与 `r`（`r 196, −26°`），半径 196 保证符号外缘离金属环至少 6px，右缘不越过 `GLYPH_CLIP.maxX = 515`。道具倍数 `1.45`，其余外侧符号 `1.35`，贴眼符号 `1.3`。
- **几何与质感参数只有一处入口**：[`ui/face/face-style.ts`](ui/face/face-style.ts)。头部半径、眼位、超椭圆指数、柔边、槽位、符号倍数、颗粒与地平线都在那里。
  - 不是全部数值都在那里：眼内渐变焦点（`0.34 / 0.52 / 1.42`）、暗边起始半径、1.6px 内沿倒角、各符号自身的路径仍在 `face-drawing.ts`。这些是材质与图形细节，改动频率低。
- **管理页返回锚点**：竖轨顶部的 `44 × 44pt` 圆形按钮内是两枚 `eye-core` 竖向圆角眼，与主页同源。
- 背景纹理覆盖整屏；表情的缩放与中心位置根据系统安全区实时计算，横屏时避开两侧的摄像头挖孔或刘海。

### 3.2 外围轻量控件
- **普通主页（窗 · 光）**：右上不挂常驻控件；右半屏信息区纵向展示时钟、日期、状态短语（`陪伴待机` / `实时聆听中` / `Agent 思考中` / `LULU 说话中`）、实时细节与上次事项，首次唤醒引导放在信息区底部。
- **底部通栏 Dock**：左端是 `连接设置`（`testID="connection-settings"`，进入全屏后台管理空间），中间是输入／对话入口与唤醒状态波形，右端仅在 LIVE 会话进行中显示结束／打断控制（有任务时变为停止）；待机不提供手动开启 LIVE 的入口。
- **插件舞台宿主安全栏**：插件接管舞台时右上保留 `退出舞台`、仅 LIVE 会话进行中出现的语音结束／打断、停止任务、`对话` 与 `连接设置`，固定最高栈层。
- **唤醒引导 / 字幕胶囊**：待机未关闭引导前显示对称 7 阶声波纹与固定唤醒词提示 `( 说 Hey LULU / 嘿露露 唤醒我 )`；缺少语音 Key 或麦克风权限时改为配置／授权提示并点击进入语音页。有活跃转写或回复时切换为字幕胶囊（轻触查看完整回复）。

---

## 4. 后台管理空间规范（「结构 3」· `ManagementShell`）

后台取代多层模态弹窗堆叠，统一收口 **`模型`**、**`语音`**、**`家居`**、**`任务`**、**`定时`**、**`插件`**、**`设置`** 七个一级模块（将实时语音从文本 LLM 模型配置中独立拆出，新增本机定时调度与勿扰空间及插件生态空间，并将外观与多语言等通用设置收口至独立的「设置」页）。

### 4.1 三段式空间骨架与横竖屏自适应

1. **横屏管理态（扣除 64pt 导航轨与 40pt 内容内边距后的内容区宽度 ≥ 600pt，约窗口宽度 ≥ 704pt）**：
   - 各区域背景铺到屏幕边缘，安全区只约束内容：导航轨向左侧挖孔区延伸；导航轨背景与分隔线贯穿到底部，工作区避开底部安全区。Android 额外上报的挖孔补偿与系统安全区在这些区域内部消费。
   - **第一段：左侧 64pt 导航轨（`bg-sidebar` + 右侧 `1px` `border-border`）**
     - **顶部返回锚点**：`44 × 44pt` 圆形微缩桌宠按钮，与主页新的圆头同源；内部固定采用 `stage-bg` 深色底与两枚 `eye-core` 竖向圆角眼，点击即刻返回全屏桌宠主页。仅 iOS 渲染；Android 用系统返回手势，避免 `8 × 44pt` 在 `341pt` 可用高度里挤出最后一项。
     - **中部模块导航**：垂直排列 7 个入口，每项图标下带 12pt 短标签（字号遵守 §4.2 下限），热区 `56 × 44pt`、`accessibilityLabel` 必填。家居在线、存在活跃定时规则时显示 `verified` 绿点，存在 `unconfirmed` 定时规则或待审批调度交互时优先显示 `warning` 黄点。
     - **底部状态点**：展示本机运行时就绪状态。
   - **第二段：页内页头（每个空间内容区的第一行）**
     - 页名 `28pt` / `500` + 等宽拉丁名 `12pt`（`Model` / `Voice` / `Home` / `Tasks` / `Schedule` / `Plugins` / `Settings`）。拉丁名用 sentence case，字距 `0.2`，不再全大写宽字距。页头右侧只放当前页的主操作，没有全局顶栏。
     - **统一工作台（`Workbench`）**：七个空间共享同一骨架——横屏为左侧 **索引栏 264pt**（集合、分区导航、筛选或实时状态）＋ 右侧 **内容栏（内容上限 560pt）**，两栏各自独立滚动并以一道竖 hairline 分隔；工作区总宽上限 860pt 并居中。索引栏导航行统一为 `NavRow`（标题 + 次要说明，选中态 `secondary` 填充 + `muted-foreground` 1px 描边），内容栏的表单与设置区块统一通过 `Section` 以 hairline 分段（家居网格与设备控制沿用各自控件）；`SelectRow` 与输入控件宽度永远不超过 560pt。内容区宽度 `< 600pt` 时折叠为单栏 ≤560pt 的钻取形态：先显示索引页，选中后进入带左上返回按钮的详情页。
     - **`模型`**：索引栏按「已配置 / 推荐 / 更多服务商（默认折叠）」分组呈现服务商（当前使用 / 已配置 / 未配置），多通道品牌在选中品牌下方展开接入方式子行；内容栏先呈现渠道标题、渠道说明与「高级设置」折叠入口，普通服务商默认只展示认证动作（OAuth / API Key，顺序跟随 `authTypes`）、凭证 / 默认模型记录行与可用模型列表；协议、端点、base URL 与手动模型 ID 等字段收进高级，认证区首屏必须能看到当前渠道的主操作并提供「获取 API Key」帮助入口。Android 键盘避让同下：键盘显示后若剩余高度不足 300pt，页头与钻取标题暂时收起让位给表单，并把聚焦输入框滚入键盘上方可视区；Select 弹出前先收起键盘。
     - **`语音`**：索引栏是实时状态（声波、状态词、固定唤醒词 `Hey LULU / 嘿露露`；仅会话进行中显示结束 / 静音 / 打断；无手动开启 LIVE 与唤醒开关，麦克风未授权时显示明确权限提示与授权／系统设置入口）与窄屏下的「服务配置」入口；内容栏默认是服务商（带一行说明）、凭证、音色选择与试听按钮的纵向表单；服务端点和官方文档收进「高级设置」折叠区；试听按钮在无 Key 时禁用，试听只播放预录音频或文本，不依赖麦克风权限；音色仅从内置预设选择。
     - **`家居`**：我的设备 / 服务绑定标签位于索引栏顶部；设备页签的索引栏是房间列表，内容栏是所选房间的 Bento 网格，点击设备后在同一内容栏钻取到设备控制（宽屏在内容栏顶部返回网格，窄屏用工作台返回），编辑布局在网格内完成；服务绑定页签聚焦普通用户连接路径（米家账号与小米视频账号合并、Home Assistant、离线演示），来源开关、诊断信息与停用连接收进「连接状态与高级」分区，原始诊断默认折叠，地区选择使用 Select 行，米家视频登录沿用单列 ≤560pt 表单。
     - **`任务`**：索引栏是任务历史（标题、状态与更新时间，底部翻页），内容栏是详情（标题 + 概览 / 执行过程 / 回执三个标签页）。没有历史记录时改为整页居中空态，`开始新对话` 只出现一次（页头或空态），不保留空白检视栏。
     - **`定时`**：索引栏顶部是 `规则 · N / 勿扰时段` 标签；规则页签下依次是全局“自动跟进”开关（带说明）、来源 Select 与规则列表；规则表单默认只显示一次 / 每天 / 固定间隔与常用时间快捷项，Cron 表达式与执行策略收进「高级设置」；勿扰页签下是主开关、当前状态与时段列表，窄屏提供「系统通知」入口，时段编辑提供每天 / 工作日 / 周末快捷选择；内容栏的系统权限与精确闹钟配置复用 `SystemPermissionsSection`，GitHub 令牌已迁移到设置页。
     - **`插件`**：索引栏是搜索框、分类 Select（仅列出当前存在插件的分类）与插件列表（名称 / 分类与状态）；内容栏是选中插件的详情（状态、启用开关或内置核心徽标、未满足的依赖、插件专用设置），版本、已满足依赖、CLI 管理与执行日志收进「高级与诊断」折叠区；宽屏两栏并排，窄屏钻取到详情并由工作台提供返回。
     - **`设置`**：单页分组滚动列表（宽窄屏一致，不再使用索引 + 详情钻取）：顶部“配置状态”展示对话模型 / 实时语音 / 家居连接状态与直达入口；“通用”分组内联外观、语言 SelectRow 与“重新显示首页引导”；“自动化与权限”分组含任务确认方式单选列表与系统权限区块；“账号与连接”含 GitHub 只读令牌折叠表单；高级分组提供功能与插件入口。简单位置一次可见即可修改，保存反馈在页面顶部统一显示。
   - **外层容器**
     - 外层窗口严禁整体滚动；列表或长内容只在索引栏与内容栏内独立挂载 `Scroll`，工作台通过 `indexScrollKey` / `detailScrollKey` 在切换页面、分区或选中项时恢复到各自顶部或上次偏移。
     - 横屏 `390pt` 视口下保持紧凑表单密度使主操作首屏完整可见；窄屏钻取页头只保留返回按钮与当前项标题。
### 4.2 视觉层级、控件几何与交互准则

1. **平面色阶分层，克制阴影**：
   - 基础分栏与内容面仅通过 `background`、`sidebar`、`secondary`、`muted` 的色阶对比和 `1px` `border` 划分边界，**不对常规内容面施加阴影**；阴影仅用于悬浮在内容之上的 `Dialog`、`Popover`、`Menu`、`Select` 弹出面。
2. **中性面 + 描边选中态**：
   - 导航按钮、标签页、列表行（`NavRow`）、可用模型行与插件行用 `secondary` 填充 + `muted-foreground` 1px 描边 + `foreground` 500 文字表达选中，**不再用 accent 文字铺满每个选中项**；筛选与地区等单值选项收进 `SelectRow`，不再排成按钮墙；主操作、开启态开关和语音声波是每屏的 accent lead，通常不超过两处。**严禁使用单侧边条（Leading-edge bar）**。
3. **触控热区与字体排印**：
   - 移动端所有可点击行、胶囊、图标按钮保证至少 **`44 × 44pt`** 触控热区。
   - 全应用字号底线为 `12pt`（`text-xs`）；页面 / 章节标题用 `500`，正文用 `400/500`，`600` 只留给极少数强调；12pt 标签字距为 `0`（页头拉丁名作为章节号保留 `0.2`），40pt 以下不使用负字距。系统 UI 字体用于常规界面文案，等宽字体（`font-mono`）专用于 API Endpoint、Model ID、OAuth 设备码、命令回执与 SHA-256 摘要。
   - 字号六档：`12`（标签 / 元信息）、`13`（次要说明）、`14`（按钮等控件）、`15`（正文与输入）、`19`（章节标题）、`28`（页名）。三处局部特例：主页时钟 `46`、OAuth 设备码 `24` 等宽、谁是卧底发言倒计时 `23`。
   - 间距用 4px 步进；`2px` 只给文字与图标之间的贴合微调，`6 / 7 / 9 / 10 / 14` 这类中间值不再新增。控件横向内边距 `12`（胶囊 / 普通按钮）或 `16`（独立大按钮），输入框纵向内边距 `8`。
4. **动作语义与审批门禁**：
   - 同一决策区域最多保留 **1 个 `primary` 主提交按钮**；进行中的异步保存或授权操作必须锁定重复提交并保留用户输入。
   - 文案遵循上下文精简原则：导航目的地只用精准名词（`模型`、`语音`、`家居`、`任务`），按钮直接写明动作结果（`保存配置`、`刷新设备`、`退出账号`）。
   - 模态 `Dialog` 仅保留给短促关键决策（高危工具单次允许 `approval`、Agent 追问 `question`、完整长回复查看）；高危审批必须明确列出操作类型、目标路径或命令参数（文件写入需展示完整待写入内容），单次允许仅对当前当次点击生成的会话有效。

### 语音服务官方文档入口

- 「语音服务」标题右侧提供「官方文档 ↗」，目标随当前服务商切换，未配置凭证时也可打开；通过系统浏览器访问对应实时语音指南。
- 使用共享 `ExternalLink`，保留 link 无障碍语义、键盘激活与至少 48pt 触控热区；浅色、深色均使用语义颜色。
- 动效：hover / pressed 背景沿用 muted 色阶，使用 150ms 颜色过渡；切换服务商立即更新链接目标及无障碍名称。

---

## 5. 横屏可变形首屏舞台规范（Morphable First-Screen Stage）

当具身前台插件（如桌游裁判、视觉伴随、空间协作）通过 `ctx.stage.usePresentation(...)` 请求首屏舞台租约时，前台主页在不卸载单实例 `<RobotFace />` 的前提下完成空间连续变形：

Host API v3 的 `PluginStagePresentation` 只声明 `surfaces` 与 `hostChrome`：`surfaces.canvas`、`surfaces.capsule`、`surfaces.drawer`、`surfaces.companion` 表达舞台需要哪些槽位，`hostChrome.hideDefaultDock` 与 `hostChrome.confirmSystemBackExit` 表达宿主界面策略。插件 adapter 只返回 `StageCapsule` / `StageCompanion` / `StageCanvas` / `StageDrawer` 四个 ReactNode；定位、抽屉档位与手势、弹簧动画、返回键处理、槽位错误隔离及崩溃上报统一由宿主 `PluginStageShell` 持有。

App 通过 `resolvePluginStageMount()` 取得互斥 mount 状态：只有插件 snapshot 与已注册 adapter 同时存在时才进入 `ready` 并挂载舞台壳；`none` 显示普通首页与恢复入口；`failed` 保留基础首页和默认 dock，以 `StageAdapter` 槽位上报一次崩溃，并继续提供 `exitStage`，确保上报失败时用户仍能释放舞台。失败态不会自动关闭管理页，也不会取得插件 posture 或隐藏默认 dock 的宿主策略。

> **圆形头的浮层胶囊**：`STAGE_BASE_PILL_WIDTH / HEIGHT = 360 / 330`，近似正圆；旧的 `588 × 250` 横排胶囊容纳不下 320 直径的圆头，会让上下超出 10–20pt。`frameless` 与 top-bar 胶囊宽度同步使用这一口径。

1. **五种姿态（`FaceStagePosture`）与单实例连续性**：
   - `full`：默认全屏陪伴态，双眼居中铺满安全区。
   - `floating_top`：缩放至 `0.20–0.36`（`pill` 默认 `0.32`，`frameless` 支持缩至 `0.20–0.24` 嵌入顶栏中央净空区，不额外挤压下方 `StageCanvas` 纵向空间），自动避让右上角主控胶囊组，支持 `pill`（`stage-pill-bg` + `stage-pill-border`）或 `frameless` 外框。
   - `docked_corner`：缩放至 `0.20–0.42`（默认 `0.28`）停靠于顶栏下方的 `top_left` 或 `top_right` 安全区角落，绝不与顶栏系统控制柄重叠。
   - `split_left`：左栏保留伴随表情（比例 `0.28–0.52`，默认 `0.38`），右栏让渡给插件 `StageCanvas` 交互画布；当插件提供 `StageCompanion` 槽位时，左栏表情中心上移为 `leftCompanion` 区域让出表情正下方伴随文案与胜负主标题空间。
   - `minimized_pill`：极简胶囊态（缩放 `0.22`）悬浮于顶部中央，为底部大抽屉或画布留出最大纵向交互空间。
2. **Adapter 边界、四类插件插槽、顶栏单行化与故障熔断隔离**：
   - adapter 的 `useSlots()` 整体由宿主 `StageAdapter` ErrorBoundary 包裹；`StageCanvas`（`zIndex: 10`）、`StageCompanion`（`split_left` 左栏下方，`zIndex: 16`）、`StageCapsule` 与四档位 `StageDrawer`（`closed` / `peek` / `medium` / `large`，`zIndex: 25`）再分别包裹独立 `<ErrorBoundary>`。任一 adapter 或槽位抛错立即上报 revision、槽位与底层错误，并触发 `exitPluginStage` 自动复位至 `{ kind: "full" }`，保障 LULU 主表情永不崩溃。
   - adapter 子树只按 `adapter.pluginId` remount；同一插件的普通 revision 更新不得清空 adapter 的输入、滚动、防窥或 history 状态。槽位边界使用稳定槽位 key，仅让槽位内容随阶段更新。
   - `surfaces` 是 adapter 的槽位契约：声明存在的 surface 必须返回非空节点。宿主在 `useSlots()` 后执行 `assertDeclaredStageSlots()`，缺失时以 `ERR_PLUGIN_STAGE_SLOT_MISSING` 和具体槽位列表进入 `StageAdapter` 错误边界，不得静默跳过；定位、抽屉、返回键与错误边界由宿主负责，adapter 不复制宿主行为。
   - 当 `PluginStagePresentation.surfaces.capsule.placement === "top_bar"` 时，`<StageCapsule />` 直接替换顶栏左侧通用状态文字，避免顶栏与悬浮胶囊双行堆叠；当 `drawer` 处于 `large` 遮挡 `StageCanvas` 时自动隐藏底层画布防止半透明重影。
   - `surfaces.drawer.initialDetent` 决定插件阶段重新挂载或 revision 更新时的初始档位，`surfaces.drawer.allowUserSwipeCollapse` 决定手势和档位循环是否可收到 `closed`；档位状态由 `usePluginStageView` 持有。插件 adapter 可读取当前档位，并通过 context 请求宿主切换档位，但手势、弹簧与返回键仍由宿主实现。
3. **宿主安全不变量（Unblockable Host Safety Bar）**：
   - 顶栏右侧主控胶囊组（`退出舞台`、`LIVE 语音`、`对话`、`连接设置`）固定处于最高栈层（`zIndex: 40`），外层布局容器统一使用 `pointerEvents: "box-none"`，确保插件画布可正常点按且任何插件视图均无法遮挡或拦截宿主退出与安全控制。其中 `LIVE 语音` 仅在会话进行中显示结束／打断控制，待机不提供手动开启入口。
   - 在 `hostChrome.hideDefaultDock === true` 或 `StageDrawer` 展开期间，宿主 Layer 40 底部 `ResponsePreview`（`subtitle-capsule`）一律保持隐藏，严禁在插件交互面板底部盖上全局字幕胶囊或吞掉触控。

### 5.1 首屏舞台动效清单（Motion Inventory）

| 触发场景（Trigger） | 动画属性（Animated Channels） | 曲线 / 弹簧参数（Curve / Spring） | 无障碍降级（`reduceMotion()`） |
| :--- | :--- | :--- | :--- |
| `FaceStagePosture` 五态空间切换 | 单实例表情层 `translateX`、`translateY`、`scale` 与胶囊外框（零宽高重排） | 位移与缩放使用原生 `AnimatedValue.spring`（`stiffness: 280, damping: 30, mass: 1`，近似临界阻尼无回弹）；胶囊外框 `opacity` 使用 `AnimatedValue.timing (180ms easeOut)` | 跳过动画直接 `.set(target)` 瞬时到位 |
| `StageDrawer` 档位切换与手势松手吸附 | 抽屉 FLIP `translateY` + 底部同色连续延展裙边（结合 `PanEvent.velocity.y` 速度投射与 `cancelled` 回弹） | 原生 `AnimatedValue.spring`（`stiffness: 320, damping: 32, mass: 1`） | 跳过弹簧直接 `.set(0)` 瞬时吸附 |
| `StageCanvas` / `StageCompanion` / `StageCapsule` 挂载入场 | 容器 `opacity` | `createMotion({ enter: "fadeIn", duration: 180 })` 原生淡入 | 自动跳过淡入瞬时呈现 `opacity: 1` |
| 顶栏 `退出舞台` 胶囊点击反馈 | 按压态透明度 `active:opacity-75` | 系统即时触控反馈 | 保留即时明度对比反馈 |

---

## 6. 具身桌游舞台与防窥交互规范（Embodied Tabletop Stage · `undercover`）

面向 4–12 人线下桌面聚会，LULU 作为居中主持人承载 **本机发词** 与 **局域网手机扫码发词** 双模体验，所有主持端视图严格受控于 `844 × 390` 横屏安全区与 `ui/theme.json` 语义令牌；玩家页由手机浏览器自行承载，允许竖屏。

### 6.1 舞台槽位、顶栏胶囊与线性图标
- **前台首屏插槽（`StageCapsule` / `StageCanvas`）**：采用不透明哑光深炭舞台面板（`stage-panel`、`stage-tile`、`stage-pill-border`、`stage-fg`、`stage-pill-fg`、`stage-muted`）配合 `1px` 细分割线消除层层套卡。主行动按钮统一使用暖米实心填充（`eye-core` 作底、`stage-bg` 作字）。座位状态只用 `stage-fg` / `stage-muted` 两档文字色、`stage-tile` 砖块底与座位号表达，绝不只靠颜色区分。
- **槽位存在性**：谁是卧底只声明 `capsule` 与 `canvas`，`surfaces.companion` 恒为 `false`、`surfaces.drawer` 恒为 `null`；手机端由 LAN 玩家页承载，不在主持端重复渲染抽屉或伴随区。
- **顶栏一体化胶囊（`surfaces.capsule.placement: "top_bar"`）**：全阶段在宿主顶栏左侧单行展示阶段短标、轮次、语音状态与最近一句主持播报，右侧提供 `[⋯]` 控制入口。暂停、静音、重播、扫码房间、终止本局与「退出谁是卧底」统一收口于原生 `<Menu>`，破坏性动作由原生 `AlertDialog` 二次确认。
- **画布内容**：大厅展示人数、卧底/白板配比、座位昵称与扫码面板；发牌展示当前座位与按住看词；轮次、发言、投票、票型揭晓与终局共用同一画布，按阶段切换内容而不新增弹层。
- **扫码二维码表面（`<QrCodeCanvas />`）**：固定使用 `token("face-ivory-core")` 绘制 4 模块静区浅底、`token("stage-bg")` 绘制深色码点，保证浅色与深色系统外观下均维持高反差深码浅底极性；轻点二维码弹出居中横屏 `<Dialog>`，`844 × 390` 横屏下码面尺寸为 `256 × 256pt`，点击遮罩、放大码面或关闭按钮即可收起。
- **后台配置页（`UndercoverSettingsView`）**：沿用 `ManagementShell` 与插件详情工作台内容栏单列滚动，提供人数预设、卧底/白板配比、发词载体、词库语言与发言时长；「进入大厅」在已处于大厅时幂等，不重复推进状态。

### 6.2 防窥门禁（Hold-to-Reveal Privacy Shield）
- 发牌阶段默认覆盖不透明防窥门禁层，未解锁前底层不渲染词面；本机模式与扫码模式共用同一发词语义。
- **触屏按住防窥**：基于语义 `<Button>` 的 `onPressDown` 与 `onPressUp` 实现——手指按住（持续 `>= 220ms`）期间揭开词面；手指抬起或滑出瞬间 **`0ms` 瞬时闭合遮罩**，杜绝递手机瞬间的余光泄密。
- **键盘与辅助功能等价路径**：轻点或键盘 `Enter` / `Space` 激活（`< 220ms`）切换至显式展开态并提供独立 `44 × 44pt`「隐藏词面」按钮；点击「确认领词」时同步强制归零门禁状态。
- 舞台所有 `stageInputId` 随状态推进刷新，旧输入回执被拒绝并保留 `stage` / `code` / `reason`，不会静默吞掉。

### 6.3 谁是卧底舞台动效清单（Motion Inventory）

| 状态变化类别 | 原生动效工具与令牌参数 | 无障碍降级（`reduceMotion()`） |
| :--- | :--- | :--- |
| **1. 按压与悬停**：座位砖块、操作按钮、人数预设、分段项与二维码触发卡 | 悬停/边框色阶过渡 `transition-colors duration-120`；按压反馈 `transition-transform duration-180 active:scale-[0.97]` + 明度加深，禁用态屏蔽按压缩放 | `motion-reduce:active:scale-100`，仅保留即时明度与边框色阶切换 |
| **2. 图标与标签切换**：舞台胶囊阶段短标、播报/静音图标、计时数字 | 倒计时与票数采用 `tabular-nums` 等宽数字防抖动；胶囊文案 `180ms` 淡入切换 | 瞬时更新数字与图标，无闪烁 |
| **3. 内容入场与离场**：大厅到发牌、发牌到轮次、票型揭晓与终局底牌 | 画布容器 `createMotion({ enter: "fadeIn", duration: 180 })`；座位就绪与终局揭晓采用 `180ms–240ms` 轻量淡入 | 跳过淡入动画，阶段面板与座位/底牌瞬时呈现 |
| **4. 浮层与防窥盾开合**：长按防窥盾揭开/闭合、`[⋯]` 原生 `<Menu>`、二维码放大 `<Dialog>`、退出确认 `<AlertDialog>` | 揭开防窥盾时内容层 `180ms easeOut` 呈现；**松手遮蔽时 `0ms` 瞬时闭合遮罩（安全优先）**；`<Menu>` 从顶栏锚点展开/收起；`<Dialog animation={reduceMotion() ? "none" : "fade"} />` | 揭开、遮蔽、菜单与弹窗均为 `0ms` 瞬时显隐 |
| **5. 用户触发的布局变形**：阶段推进驱动 `floating_top`（大厅与投票）↔ `split_left`（发牌、发言与终局） | 宿主 `StageFace` 单实例对 translate、scale 与 pill opacity 使用 `Animated.timing`（`POSTURE.durationMs = 260ms`、`Easing.out(Easing.cubic)`） | 宿主直接 `.setValue(target)` 瞬时切换姿态 |
| **6. 实时连续状态**：发言环形倒计时弧、扫码座位认领 `✓` | `<Canvas>` 进度弧随剩余秒数连续绘制，最后 `10s` 切换 `token("warning")` 语义色；座位认领标记即时出现 | 倒计时弧按整秒离散步进更新，不播放呼吸脉冲 |

## 7. 任务界面动效清单

| 触发 | 样式与反馈 | 减少动态效果 |
| --- | --- | --- |
| 选中任务、按压列表行 | 复用管理空间颜色，行内标记选中位置，背景色在 120ms 内过渡，行高保持稳定 | 直接切换色阶 |
| 切换详情标签 | 标签栏指示线移动，保留各标签的滚动位置 | 指示线和内容直接切换 |
| 翻页或切换任务 | 新一页列表和新任务详情从顶部显示，状态和时间使用等宽数字 | 内容立即更新 |
| 执行状态、输出或回执到达 | 在当前标签内就地更新状态、记录和数量 | 内容立即更新 |

---

## 8. 监控视频全屏视图与动效清单

面向智能家居摄像头的实时监控查看，采用独立内聚组件 [`CameraMonitor`](ui/management/home/CameraMonitor.tsx) 统一管理内联预览与全屏观看状态：

1. **单实例原生视频交接（Zero-Reconnect Surface Handoff）**：
   - 当存在活跃 `sessionId` 时，内联视口整块作为单一语义 `<Button>` 热区（右下角叠加 `pointerEvents: "none"` 的 `bg-glass-bg` + `border-stage-pill-border` 放大角标，严禁嵌套交互控件）。
   - 进出全屏不销毁底层会话，严格保证同一时刻全树仅挂载 1 个 `<CameraVideo>` 实例（非全屏挂载内联节点，全屏挂载 `<Dialog>` 内节点）。
2. **全屏承载层与深色舞台 HUD**：
   - 使用 `<Dialog presentation="fullScreen" statusBar={{ hidden: true, animated: true }} android={{ statusBarTranslucent: true }} closeOnEscape={true} closeOnSwipe={false} closeOnBackdropPress={false} />`，基底采用 `bg-stage-bg`（OLED 深炭/纯黑底），视频铺满 `absolute inset-0` 并维持原始宽高比居中渲染。
   - 顶部左/右胶囊（状态/摄像头名称/分辨率、重连、退出全屏）与底部状态及可选云台四向控制盘（`136 × 136pt`）统一遵循模态内部 `safeAreaInsets()` 安全区避让，HUD 表面色取自 `ui/theme.json` 语义令牌：画面底用 `stage-bg`，诊断条用 `stage-panel` 底 + `stage-fg` 字，状态胶囊文字用 `stage-fg`；其余按钮复用共享 `Action` 组件，不单独定义 HUD 色板。
   - 正在流畅播放且未操作云台时，HUD（Heads-Up Display，平视叠层控件栏）在 4 秒无交互后自动隐藏；轻触画面可即时显隐，连接中、缓冲中、断流出错或云台转动期间锁定显示。

### 8.1 全屏监控动效清单（Motion Inventory）

| 状态变化类别（Category & State Change） | 原生动效工具与令牌参数（Tool & Motion Tokens） | 无障碍降级（`reduceMotion()`） |
| :--- | :--- | :--- |
| **1. 按压与悬停（Press & Hover）**：内联全屏触发卡与放大角标、全屏 HUD 重连/退出/恢复按钮、全屏云台方向按钮 | 内联触发卡使用 `transition-opacity duration-150 active:opacity-80`；HUD、恢复与云台按钮统一使用 `transition duration-150 active:scale-[0.95]` 与悬停底色提升，禁用态保持静止 | `motion-reduce:active:scale-100`，仅保留即时明度/边框反馈 |
| **2. 图标与标签切换（Glyph & Label Swap）**：全屏顶部状态圆点与播放/缓冲/异常文案、分辨率 `tabular-nums` 等宽数字、云台转动中提示 | 文本与状态点在固定容器高度内就地更新，数字使用 `tabular-nums` 防止横屏抖动 | 瞬时更新状态点与文案 |
| **3. 选中态滑动（Sliding Selection）**：本视图无 | 无 | 无 |
| **4. 内容入场与离场（Arriving & Leaving Content）**：无流占位（加载/错误）与实时画面切换 | 容器随 `sessionId` 条件就地切换，状态文案与操作按钮稳定居于视觉中心 | 瞬时切换状态内容 |
| **5. 浮层开合（Opening & Closing Surface）**：全屏 `<Dialog>` 开合、全屏 HUD 控制栏显隐（点击画布或 4 秒无操作自动收起） | 全屏 `<Dialog animation={reduceMotion() ? "none" : "fade"} />`；HUD 容器绑定单一 `AnimatedValue` 驱动 `opacity`：`timing(1, { duration: 180, easing: "easeOut" })` 展开、`timing(0, { duration: 150, easing: "easeIn" })` 收起 | `<Dialog>` 使用 `"none"`；HUD `opacity` 直接 `.set(0 / 1)` 瞬时切换 |
| **6. 布局变形（Layout Change）**：本视图无（通过互斥单实例交接而非宽高变形过渡） | 无 | 无 |
| **7. 拖拽与松手释放（Drag & Release）**：本视图无（禁用模态下拉误关） | 无 | 无 |
| **8. 加载与进度（Loading & Progress）**：连接视频中、缓冲中、云台转动提示 | 复用共享 `<LoadingIndicator stage={true} />` 旋转圆弧进度环（全屏顶部/左下角使用 `inline={true}` 紧凑样式） | `<LoadingIndicator />` 自动停转静止展示 |
| **9. 实时连续状态（Live & Continuous）**：`CameraVideo` 原生硬解码视频帧渲染 | 原生层（iOS `AVSampleBufferDisplayLayer` / Android `TextureView` + `EGLSurface`）按视频流帧率渲染，切换画布时立即重绘最新保留帧避免黑屏 | 视频实流按原生解码帧率正常播放，HUD 与辅助提示无闪烁 |

---

## 9. 「定时（Schedules）」空间与多任务审批队列规范（`ui/management/schedules/SchedulesSpace.tsx`）

1. **多任务交互审批队列（`pendingInteractions`）**：
   - 取代单槽交互状态，按 `(taskId, id)` 维护队列并优先展示 `"foreground"` 前台任务交互，其次展示 `"schedule"` 后台定时规则交互。
   - 任一任务结算或取消时仅通过 `clearInteractionsForTask(taskId)` 移除该任务对应交互，严禁清空并发运行中其他任务的待审批弹窗。
   - 全局审批 `Panel` 顶部在排队数量 `> 1` 或来源为 `"schedule"` 时展示归属条（如 `定时任务 · <ruleTitle>`）与等宽排队计数徽章（`1 / N`，`fontVariant: ["tabular-nums"]`），拒绝/停止按目标 `taskId` 精准路由至 `respondTask` 或 `cancelTask`。
2. **布局与视觉约束**：
   - 全部颜色读取 `ui/theme.json` 语义令牌（零硬编码色值、常规卡片零阴影、圆角填充选中态禁止单侧边条、`>= 44 × 44pt` 触控热区）。
   - 横屏规则子视图与勿扰子视图统一使用 `Workbench`：索引栏放标签、来源 Select 与规则/时段列表，内容栏放检视/编辑表单；数字与时间统一使用 `tabular-nums`。

### 9.1 「定时」空间动效清单（Motion Inventory）

| 状态变化类别（Category & State Change） | 原生动效工具与令牌参数（Tool & Motion Tokens） | 无障碍降级（`reduceMotion()`） |
| :--- | :--- | :--- |
| **1. 按压与悬停（Press & Hover）**：规则行、按钮、星期选择器 | `active:opacity-70 transition-colors duration-150 motion-reduce:transition-none`；列表行加深背景（`hover:bg-secondary` / `bg-muted`），`ActionButton` 与胶囊统一使用透明度按压反馈 | `motion-reduce:transition-none`，色阶与按压反馈瞬时响应 |
| **2. 图标与标签切换（Glyph & Label Swap）**：状态点、规则数、`立即运行` 图标、下次触发时间 | 计数与时间使用 `tabular-nums` 防抖动；`立即运行` 加载态复用 `IconButton` 原生 `createMotion` 旋转动效 | 立即切换文案与静态图标，停转 |
| **3. 选中态切换（Sliding / Selection）**：顶栏 `规则 / 勿扰时段`、来源筛选、规则列表行、触发类型与策略切换 | 整块圆角填充色在 `transition-colors duration-150 motion-reduce:transition-none` 内平滑过渡，行高与对齐轴稳定，禁止使用单侧边条 | `motion-reduce:transition-none` 瞬时切换选中填充 |
| **4. 内容到达与离场（Arriving & Leaving Content）**：子视图、执行记录、通知交付轻提示 | 管理空间页面由 `ManagementShell` 的隐藏页面容器（`display: none`）保留；空间内子视图由条件渲染与 `Workbench` 的 `indexScrollKey` / `detailScrollKey` 恢复滚动偏移；新执行记录与提示就地更新 | 瞬时呈现 |
| **5. 浮层开合（Opening & Closing Surface）**：新建/编辑规则与勿扰 `Dialog`、删除 `AlertDialog` | `Dialog` 使用 `animation={reduceMotion() ? "none" : "fade"}` 并适配 `keyboardFrame().height`；删除走原生 `AlertDialog` | `0ms` 瞬时开合（`"none"`） |
| **6. 布局变化（Layout Change）**：条目增删、跨午夜提示显隐、Cron 预览展开 | 在所属 `<Scroll>` 容器内稳定重排，外层无整页跳动 | 瞬时更新 |
| **7. 拖拽与手势（Drag & Release）**：列表与表单滚动 | 仅使用原生 `<Scroll>` 滚动物理回弹，无自定义拖拽 | 原生滚动 |
| **8. 加载与进度（Loading & Progress）**：规则 `running` 状态、设置页 GitHub 令牌在线校验 | 规则运行态徽章与 GitHub 令牌校验复用 `LoadingIndicator inline` 旋转圆弧 | 静止圆弧展示 |
| **9. 实时连续状态（Live & Continuous）**：勿扰生效态指示、下次触发时间倒计时 | 按分钟边界离散刷新（仅基于 `scheduleClockTick` 与 `scheduleSettings` 计算），无高频闪烁 | 同样离散刷新 |
