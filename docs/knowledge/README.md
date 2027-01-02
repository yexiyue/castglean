# 项目知识库

[推理引擎与设备实测](decisions/gpu-inference-metrics.md)记录自动选择、隔离自检、Windows 独显识别、组件下载恢复、缓存生命周期、就绪判定和性能分析边界。

[国内平台权重核验](plans/domestic-model-weights.md)按当前清单对比魔搭、GitCode 和魔乐，附[逐文件 SHA-256 与固定提交](plans/domestic-model-weights.csv)。区分整文件、分段和归档内匹配，开发版已按[来源决策](decisions/download-sources.md)接入 29 条可直取权重，支持跨平台续传。

[模型下载架构](plans/model-download-architecture.md)记录 hf-hub-multi 0.1.0 接入，梳理固定文件、Hub 与普通 HTTP、断点与缓存发布的职责。记录 Xet 传输量与文件覆盖量的区别、手选镜像的实测边界，不依赖自建分发。

[模型下载进度与选择器排查清单](decisions/model-resource-feedback.md)记录设置、向导、模型中心、试听、设计、听声克隆和工程制作的资源状态显示规则与验证范围。[下载进度误报等待数据](lessons/download-progress-stall.md)记录 2026-12-31 对共享缓存乱序流的复核、误报条件与已修复的界面误报。新版已通过 xet-data 会话取得文件尝试的传输载荷。

[匿名下载与限流回退](decisions/download-sources.md)说明四种互斥策略、旧配置的处理、探测与实际传输范围，以及 hf-mirror.net、国内镜像和 Sufy 的验证边界。

[内部安装标记](decisions/internal-install-marking.md)记录 `is_internal` 属性、设置开关与环境变量的设计，以及看板用 `is_internal != true` 过滤的原因。

[参考录音的本地转写模型](decisions/reference-transcription.md)记录两款模型在角色台词、项目样本与公开真人语音上的离线对照和首启选择依据。

[听声克隆的采集与交接](decisions/listen-and-clone.md)记录双来源采集、混合草稿、跨窗交接、独立创建页、入库定位和试听模型的边界。

[首听准备与分析恢复](decisions/listening-recovery.md)记录录音优先、模型准备、检查点复用、HTTP 重试边界和无内容诊断。

[TaleChime GPU 引擎交付](decisions/parallel-gpu-builds.md)记录两仓库职责、版本锁定、来源校验与历史构建耗时。

[系统 CUDA 与多模型章节加速](decisions/system-cuda.md)记录开发版替代 Windows 私有下载的决定、引擎边界、双目标包、IndexTTS 可选 cuDNN 进程、设备选择及真机验证范围。2026-12-30 补充 Windows cuDNN 复检、试听路由、管道交付和跨线程检测的编译回归。

[桌面错误报告](decisions/host-fault-reporting.md)说明前端与 IPC 诊断、异常分组、日志字段、授权代次、跨层去重、异常退出判断和 CUDA 诊断边界。

[macOS 音频请求取消](lessons/macos-audio-cancel.md)记录 0.3.2 长章异常退出的原生复现、主线程交付边界和回归方式。

[首启、试听与收听分析](decisions/activation-funnels.md)记录首次启动补报、媒体播放确认、SDK 会话地址过滤和跨端统计边界。

[Linux AppImage 与可选 CUDA 进程](lessons/linux-appimage-cuda.md)记录 Linux 打包时的驱动依赖、进程位置与无 GPU 启动检查。

[织声更名与本地数据](decisions/taletwill.md)记录 0.3.1 停止旧更新通道、保留数据标识及[音色署名升级](decisions/taletwill.md#官方音色署名)的决定。仓库改名时须同步核对 [PostHog 的 CI 授权](../posthog-release.md#接入条件)。[实现与验收索引](../desktop-studio/implementation.md)按工作流程整理了原根 README 中的验证记录与历史入口。

[多参考与全书旁白](decisions/voice-and-desktop-release.md#2026-12-27-多参考与全书旁白)记录跨页面选模与试听的一致性。

[CrabNebula 分发与恢复](decisions/crabnebula-delivery.md)记录三平台资产分工、候选与正式隔离、官网固定链接及云端发布中断的处理。

[更新缓存、安装与统计](decisions/desktop-update-receipts.md)说明为何要分离已下载、交接安装、实际启动和匿名分析的记录。

2026-12-27，[Windows 单元测试程序](lessons/local-storage-windows-validation.md#2026-12-27-windows-单元测试程序)记录测试清单与短临时路径验证。[工程旁白与历史录音](decisions/voice-and-desktop-release.md#2026-12-27-统一工程旁白)记录旧覆盖的移除、官方音色手动选模与克隆任务入队复核。[批次换声和并发读库](decisions/voice-and-desktop-release.md#2026-12-27-批次换声和并发读库)说明重试时机与本地读锁。

[辅助模型与听声克隆分析](../posthog-release.md)记录 0.3.9 正式桌面渠道、授权撤销和 6 张新增图表的口径。

[桌面发版和运营](../../openspec/changes/operate-desktop-posthog/validation.md)记录 5 条告警配额下的独立分组、客服私有草稿联调，以及[无源码映射的运行时文件](../posthog-release.md)如何影响双平台发布。

[设备来源与收听漏斗](decisions/listening-analytics.md)说明跨端安装去重、采集覆盖与合成和收听的区别。2026-12-27 补充个人克隆音色的版本核验、七日窗口、重听、撤回和首版四项看板口径。

[反馈图片与匿名历史](../../openspec/changes/add-support-images/validation.md)记录图片上传、后台原图核验、匿名用户上传与客服内嵌图的回看差异、本机缓存的隔离与清理，以及与导入页面共用原生拖放的边界。

[匿名反馈与工单访问](../../openspec/changes/add-in-app-feedback/design.md)说明为何隔离客服身份与分析身份，以及[线上工单往返](../../openspec/changes/add-in-app-feedback/validation.md#线上工单往返)中发现的远端 GUID 校验差异与原生验证边界。

[可变队列与收听位置](decisions/playback-bar-zones.md#2026-12-26-可变队列)记录制作排序、自动接播、定时与资源回收的边界。

[共享推理环境](decisions/native-runtime.md)记录 ORT 会话、宿主与 TaleChime 的 Candle 融合算子版本锁定和历史路由证据边界。

[中文章节断句、漏读和音色](decisions/narration-boundaries.md)记录八种本地模型的 D 版连续规划、WeTTS 优先和规则回退、生成记录与权重许可、Nano 回读和声音参考。

[共享缓存与单模型删除](decisions/hub-cache-separation.md)区分整套权重的共用入口和不同模型之间的共用文件。

[ONNX Runtime 离线链接](lessons/ort-offline-link.md)记录 macOS 调试构建中 Cargo 离线环境变量与静态库缓存的关系。

[工程助手的模型恢复](lessons/assistant-model-recovery.md)记录最后打开会话、未发送选择与冻结运行的边界。

保存开发过程中可以复用的规划、决策和踩坑经验。当前功能状态以[根 README](../../README.md)为准，现行功能契约以 [OpenSpec 主规格](../../openspec/specs/) 为准；[活动变更](../../openspec/changes/)记录待完成工作，工程规范以 [AGENTS.md](../../AGENTS.md) 与[工程约定](../engineering.md)为准。

[本地情绪分类与批量推理](../../openspec/changes/add-local-emotion-inference/validation.md)记录 2026-12-12 Windows CPU 下的固定权重、句对裁剪、PyTorch 对照和长度补齐开销。[共享缓存决策](decisions/hub-cache-separation.md)补充了模型中心如何管理非语音资源。[自动朗读风格](../../openspec/changes/apply-local-narration-style/design.md)记录单音色与多角色共用的模型预检和合成流程、按缓存目录共享的推理会话、只读情绪工具与录音沿用的边界。[朗读语气决策](decisions/chapter-emotions.md)记录 2026-12-14 移除独立核对流程、接入自动局部重录，以及 2026-12-15 前置多角色语气标注、Liudev 与 LLM 的选择、旧窗口恢复和音色能力提示。

[个人听书流程与职责](../../openspec/changes/archive/2026-12-07-simplify-personal-listening/design.md)记录导入、按书保存的朗读设置、首次使用提示、后台生成、缓冲和持久书签的边界。

[连续收听的计数与恢复](../../openspec/changes/archive/2026-11-30-continuous-chapter-listening/design.md)记录宿主逐章回执、播放栏中统一的章节列表，以及本项目采用固定顺序执行的依据。 [连播受理后的消息收尾](lessons/ag-ui-runtime-restore.md#2026-11-30-连播受理后的消息收尾)记录批次与回复的事务边界及重启时的恢复条件。 [连播归属详情](../../openspec/changes/archive/2026-12-01-show-listening-analysis-in-assistant/design.md)记录播放列表和助手共用批次卡时的运行关联、焦点和进度来源。[连播实机验收](../../openspec/changes/archive/2026-12-01-show-listening-analysis-in-assistant/validation.md)记录真实模型的阶段、耗时和工具诊断。

[本地模型资源与推理职责审查](plans/local-model-boundaries.md)记录 2026-12-26 初始化向导的五组资源、跨仓资源归属、共享任务和独立转写会话。

## 内容索引

| 记录 | 状态与用途 |
| --- | --- |
| [模型下载架构](plans/model-download-architecture.md) | 2026-12-31，开发版已接入。固定清单、普通 HTTP、可信缓存发布、阶段进度与分层验收 |
| [下载进度误报等待数据](lessons/download-progress-stall.md) | 2026-12-31，实测重建空窗。五秒仅撤回速率与 ETA，校验量独立显示 |
| [克隆录音与参考修订](lessons/voice-clone-capture.md) | 2026-12-30，macOS 输入流线程约束和小窗迁移、批量导入取消、录音容量预留、剪辑提交保护、播放租约、异步核对、在线描述授权、保存回执、跨书确认、参考版本冻结、按型号预检时长、采集撤回与桌面验收目录。 |
| [音色目录与应用发行的信任边界](decisions/voice-and-desktop-release.md) | 2026-12-20，音色非商业许可、目录原始字节、离线包对账、逐设备验证、默认旁白与重录身份、保存时的版本复核、应用更新与系统签名。 |
| [桌面窗口的操作、焦点与开播时序](lessons/desktop-webview-state.md) | 2026-12-20，macOS WKWebView 和浏览器。涵盖后台窗口的弹层、折叠与进度，试听切换、末尾书签和首段随任务回执到达时的自动播放。 |
| [32 角色候选制作与听评](../../openspec/changes/add-official-voice-packs/candidate-round.md) | 194 条原创参考、776 对同稿克隆，覆盖统一离线听评和回读复核。[首期定稿](../../openspec/changes/add-official-voice-packs/first-edition.md)按发行人选择交付 22 声，保留设备差异与疑点。 |
| [工程助手与章节任务](decisions/assistant-chapter-jobs.md) | 2026-12-12，主助手、固定章节列表和收听后台补分析的职责，SQLite v25 所有权、取消与恢复 |
| [Rust 宿主审计与测试拆分](../../openspec/changes/refactor-rust-audio-host/validation.md#第二轮宿主审计) | 2026-12-12，ohmyrust 0.2.1 无豁免复查方法、测试路径识别、跨任务所有权与 macOS 验证范围 |
| [音色选择器刷新后搜索词丢失](lessons/voice-picker-query.md) | 2026-12-12，Base UI 1.9.0 弹层输入框在章节刷新时保留查询的条件与回归方法 |
| [桌面开发启动与 Vite 依赖扫描](lessons/tauri-dev-dependency-scan.md) | 2026-12-10，限定 Vite 的应用入口，避免扫描 Rust 生成文档。分段核对 Vite 就绪、Cargo 构建和 macOS 原生窗口出现时间 |
| [桌面发行与更新验收](../../openspec/changes/release-desktop-app/validation.md) | [0.2.0 稳定版](https://github.com/yexiyue/taletwill/releases/tag/v0.2.0) 已公开。前两版 macOS 临时签名且未公证，Windows 未签名，更新文件由独立正式密钥签名。稳定版之间的升级待验。RC 7 → RC 8 候选通道的安装与原位重启，区分 macOS 真机、Windows 托管和 Windows 本机证据；RC 11 已完成统一 Windows 安装包和 Apple Silicon DMG 的签名草稿；RC 10 Windows 调试包验证了 NVIDIA 运行库续传与复用，并在 RTX 5070 上完成 Kokoro 合成、播放和 WAV 导出。Apple Silicon 本地 DMG 已验证 Kokoro Metal 整章合成、播放、WAV 导出和切回 CPU。当前验证边界包括签名包跨版本更新及全新 CUDA 环境。2026-12-02 起，发版流程由版本标签触发，见[发行操作](../../openspec/changes/release-desktop-app/operations.md)。2026-12-12 的 RC 16 已公开，双平台更新签名、草稿复验和匿名重下载校验通过，已验证 RC 14 复核目录冲突的修复 |
| [原生窗口统一验收清单](plans/native-acceptance-checklist.md) | 2026-12-07 汇总，2026-12-21 补充官方音色的导入收尾，尚未执行：按流程步骤列出各变更仍未做的原生窗口、其他平台、读屏、输入法与人工听感验收，对应到变更任务；实现缺口单列在末尾 |
| [Archify 架构变更验收](../../openspec/changes/archive/2026-11-26-resolve-architecture-findings/validation.md) | 2026-11-26：基线、双前端口径和宿主复测、自动化与 macOS 验证；[逐条清单](../../openspec/changes/archive/2026-11-26-resolve-architecture-findings/archify-reconciliation.md)记录原始 147 条和复测新增 20 条的逐项处置 |
| [工作台视觉层级与信息密度](decisions/workbench-visual-hierarchy.md) | 《Refactoring UI》的项目规则，覆盖操作主次、留白、排版、色彩、表面和反馈，包含三栏播放栏的章名、切章、制作进度与恢复操作的优先级，以及助手会话 |
| [分析后直接开听与精修检查](decisions/chapter-listening.md) | 2026-12-15，自动配音与旁白代读，受理和变更通知分离，暂停状态下扩展可听时长，取代普通收听常显严格检查摘要的旧决定 |
| [行内短试听的稳定定位](lessons/short-audio-controls.md) | 2026-12-16，按钮内波形图标、时钟精度、媒体归属与宽窄面板验收 |
| [助手试听的多次运行与绑定刷新](lessons/assistant-auditions.md) | 2026-12-16，模型按需盘点、设计候选回听与采用、盲听重试、丢失回执与章节刷新 |
| [跨行旁白试听错段](lessons/paragraph-auditions.md) | 2026-12-16，保留自然段坐标，工作台与选角共用宿主取文，验证长空白、范围边界和迟到结果 |
| [原文重排和滚动先后顺序](lessons/source-reflow-scroll.md) | 2026-12-15，返回原文后缩窄窗口并上滚，重测行高可能早于滚动事件，需区分用户已移动和浏览器自动限制滚动范围 |
| [播放栏的状态与操作分区](decisions/playback-bar-zones.md) | 2026-12-07：常驻与跨页播放栏分为左侧只读状态、中间走带、右侧操作三区；播放列表入口迁到右侧图标，收听时的状态规则已由「分析后直接开听」更新；含窄宽度取舍和把带状态的内容拆到两区的踩坑。浏览器回归通过，macOS 真实窗口未验 |
| [官方视觉基线](decisions/default-ui-baseline.md) | Base Nova + Neutral 和 assistant-ui Base UI。2026-12-09 记录 Animate UI 迁移及 macOS 原生亮暗复测，覆盖两级侧栏按压、普通按钮、助手页签与 Toast |
| [Agent 会话区全面 assistant-ui 化](decisions/agent-ui-on-assistant-ui.md) | 2026-11-17 随 `rebuild-agent-ui-on-assistant-ui` 落地：task-index 零聚合删除、子代理消息原生嵌套、vendored elements 约定（豁免/登记/i18n）、threadList 引用稳定化死循环教训、快捷入口结果双路径；桌面真窗口验收未做 |
| [单助手朗读与真实播放](../../openspec/changes/archive/2026-11-30-assistant-guided-production/validation.md) | 2026-11-30，根消息生命周期、绑定修订与端到端桌面验收。 |
| [历史方案，已由单助手朗读替代](../../openspec/changes/archive/2026-12-07-unify-assistant-conversations/design.md) | 2026-11-26：复用 AG-UI 消息与 assistant-ui 只读嵌套会话，保留任务事务与子任务归属。只读嵌套会话的设计未采用；变更本身于 2026-12-07 按已完成归档，交付与验证见[验证记录](../../openspec/changes/archive/2026-12-07-unify-assistant-conversations/validation.md) |
| [正文显示与角色标记](../../openspec/changes/archive/2026-12-07-refine-source-reader-display/proposal.md) | 即时悬停、按需行号和省略空白行，保留精确行操作与归属显示偏好 |
| [桌面导航历史](../../openspec/changes/archive/2026-12-07-desktop-navigation-history/design.md) | 常驻前进与后退、工程分区路由、停顿写入保护与工作台原位置往返 |
| [设置从浮层改为路由页面](decisions/settings-as-route.md) | `/settings?section=` 独立页面保留会话草稿。2026-12-21 分类直接列出，语言并入通用。2026-12-02 增补顶栏退出、连接内上一级、最近分区、原入口焦点、可调整的分类侧栏与共享布局，并记录偏好、存储、快捷键和关于的正文布局以及使用指南的移除。服务连接总览使用响应式摘要卡片，宽度取舍见[连接页设计](../../openspec/changes/archive/2026-12-07-polish-llm-service-connections/design.md) |
| [导入小说从弹窗改为独立页面](decisions/import-as-page.md) | 2026-12-08：`/import` 承载全部导入场景，所有入口只进入页面、文件选择由页内按钮或拖放触发；页头常驻主操作、进行中阻止离开、历史与焦点归还；书架导入入口移到页头右侧并移除已打开工程切换；含拖放机制与组件调研结论、未验证边界 |
| [间距尺寸体系](decisions/spacing-system.md) | 历史方案，2026-11-18 被官方基线取代。2026-11-17 随 `introduce-spacing-system` 落地：业务代码半档清零、栏高对齐 44px、档位角色表入 DESIGN.md；相对差距阶梯（非线性）与密度轴分离的取舍见记录；该变更 2026-11-23 按已替代归档，见[替代说明](../../openspec/changes/archive/2026-11-23-introduce-spacing-system/tasks.md) |
| [AG-UI 助手工作区交互重写方案](../../openspec/changes/archive/2026-11-19-redesign-agent-workspace/proposal.md) | 2026-11-17 已实现并完成本轮自动化与 macOS 原生闭环（其他平台/真实 IME 等边界见验证记录）：现有任务/状态/整组回答已切共享组件，详见[实施及来源](../../openspec/changes/archive/2026-11-19-redesign-agent-workspace/implementation.md)；审阅往返直接重写；[设计与边界](../../openspec/changes/archive/2026-11-19-redesign-agent-workspace/design.md)区分基础 UI 与 assistant-guided-production 的目标步骤、领域决定及音频卡，不保留旧交互兼容层 |
| [桌面 AG-UI 重写调研与类型实测](../research/ag-ui-adoption.md) | 2026-11-17 完成桌面协议切换，2026-11-30 升级到 `ag-ui` 1.0.0，修正 `subagents` 字段并将宿主的消息投影改为类型化构造。[OpenSpec](../../openspec/changes/rewrite-agent-ag-ui/proposal.md)与[应用验证记录](../../openspec/changes/rewrite-agent-ag-ui/validation.md)区分自动化、真实模型和桌面验收 |
| [单章工作流的 assistant-ui 组件调研](../research/assistant-ui-workflow-components.md) | 2026-11-21：单章状态栏直接复用工作台动作，记录建议、AG-UI 状态订阅、类型化工具卡和 Tool UI 注册表的适用场景；补充选角音频候选在会话内的播放与采用 |
| [AG-UI runtime 的受理与恢复边界](lessons/ag-ui-runtime-restore.md) | 2026-11-17：异步受理与草稿、受理后停止失败、完整已加载历史、工具-only 根问题与回答恢复、分页子任务归因、空会话导航、快照/活动回复归属、runId 和 RxJS 版本约束；2026-11-26 补充快捷任务流式消息重复及修复证据；2026-11-28 补充重试时清除旧执行提示的浏览器回归；2026-12-08 核对失败提示；2026-12-11 更新运行中重连保留正文和展开步骤、ZCode 操作分组、组内跟随滚动、历史翻页锚定、成功回复的过程折叠与子任务只读导航、宿主接续队列及真实桌面 GLM 验收。2026-12-12 补充工程助手单轮输入、回执核对和审批卡回放时的焦点恢复 |
| [桌面反馈贴近操作](decisions/localized-feedback.md) | 2026-11-21：章节下一步合入播放栏，示例、模型与音色反馈就地呈现；包含官方模式调研与触点巡查。2026-11-24 固定播放栏单行，版本与停顿详情移入状态浮层。2026-12-01 播放中断保留恢复目标，操作失败沿用原控件。2026-12-08 连接删除改为弹窗确认，对象离开视图的成功用顶部短暂提示回执；同日扩到删除小说、库内音色、音色候选与旧密钥清理，并定下移除后的焦点落点。2026-12-21 音色导入全部成功改用顶部提示、页面不留完成记录，含提示节点 `role="dialog"` 的定位陷阱 |
| [页面状态锚定与整页状态外壳](decisions/page-state-anchoring.md) | 2026-12-10：模型中心、音色中心、书架及内嵌集合使用与实际内容一致的首次读取骨架，空态和首次读取失败在所属结果区居中；整页路由保留导航外壳 |
| [图标导航栏与唯一设置入口](decisions/icon-navigation-rails.md) | 2026-12-11：仅两级左侧导航用线框与实心区分当前页。视图、评价、助手／检查器与追问目标使用固定线框图标 |
| [IconMCP 图标与注册表接入](../engineering.md#iconmcp-图标) | 2026-12-02 起，应用图标作为本地 SVG 组件随前端发布，shadcn CLI 生成的图标占位符按项目图标模块接入 |
| [表格行整行可点的 WebKit 限制](lessons/webkit-table-row-positioning.md) | 已修复（macOS 真实 WebView 实证）：WebKit 忽略 `<tr>` 上的 `position: relative`，首格按钮的拉伸覆盖层会铺满窗口、点击任意位置都弹详情；改为行级 `onClick` 并跳过行内控件，配单测与 e2e 回归 |
| [首次使用引导](decisions/first-run-onboarding.md) | 桌面首启用一次性引导层带到「看到章节列表」，完成标记由宿主持久化。2026-12-30 初始设置保留按设备推荐的朗读模型，增加五项可选辅助功能。真实导入后自动收尾未在原生窗口走完 |
| [Tauri 2 拖放导入链路与事件模拟](lessons/tauri-drag-drop-import.md) | 已实现（macOS 实证）：onDragDropEvent 四事件 + 全窗口接收；宿主校验收敛 `select_many`；e2e 用 fixture `fireDragEvent`，真实验收在 webview；2026-12-08 补充：原生拖放下没有现成的拖放组件，拖放区只做外观层 内 emit 对象 payload（tauri-mcp `ipc-emit-event` 会把 payload 字符串化导致监听器静默失效） |
| [组件内变体覆盖需提升特异性](lessons/tailwind-variant-specificity.md) | 已验证；2026-12-08 更正：`cn` 0.5.1 会合并同名的标准工具类，但认不出 `rounded-surface` 这类自定义命名，两者并存时仍靠 CSS 源顺序；变体类挂 `data-[variant=…]` 属性选择器；当时的 Card `variant="section"` 已随官方基线删除，做法仍适用于现行共享组件 |
| [桌面调试桥隔离与截图核验](lessons/tauri-mcp-bridge-verification.md) | 2026-12-20，macOS 实测专用开发窗口与常规窗口。Windows 开发调试需同时启用全局 API 和桥权限，输入框像素用原生截图复核 |
| [设置浮层的浏览器验证与 Playwright 定位器](lessons/settings-panel-browser-verification.md) | 已验证（Windows）：隐藏分区常驻挂载使宽定位器严格模式歧义，优先 `getByLabel`/`:visible` 限定；`isTauri()` 查 `window.isTauri`；`?theme=`/`?locale=` 仅 fixture 服务器生效；tailwind-rules 测试在 Windows 平台性失败 |
| [静阅青设计系统方案](../desktop-studio/design-system-proposal.md) | 视觉部分为历史方案，2026-11-18 被官方基线取代；表单接线、共享控件封装与恢复动作等工程交付仍在生效。2026-11-23 对账：剩余文档回写、`manual-attribution-dialog` 统一接线与真实窗口验收，见[对账说明](../../openspec/changes/unify-forms-theme-and-interactions/tasks.md)；[Tailwind 纪律调研](../research/tailwind-design-system-governance.md)含 Biome 本机探针，[表单调研](../research/form-components-and-state.md)记录选型依据 |
| [音色包导出原位反馈](../desktop-studio/voice-center-validation.md#2026-11-30-音色包导出原位反馈) | 导出控件绑定真实任务，打包计数与保存阶段分别呈现。脱离触发位置后通过任务入口回看。 |
| [声音任务会话身份与去重](decisions/voice-task-identities.md) | 已实现：移除任务后仍拒绝同身份重复启动，导入校验失败保留预览；会话上限、重启边界及验证范围见记录 |
| [产品上下文](../../PRODUCT.md) | 2026-11-13 用户确认：个人收听与首章制作优先；记录设计需遵守的产品事实、组件一致性和 UI/UX 问题清单，供 impeccable 使用 |
| [全产品制作体验设计](../desktop-studio/production-experience-design.md) | 2026-11-23 对账：功能任务多数已由后续具体变更交付并按证据勾选；仍开放的是真实工程与真实桌面审计、按官方基线的规范实测和集成证据，留待统一原生窗口验收，见[对账说明](../../openspec/changes/redesign-production-experience/tasks.md) |
| [桌面 UI 与交互问题清单](../ui-ux-audit/README.md) | 已发现问题的汇总、证据和待验证边界；详细盘点及调研见[组件与交互审计](../desktop-studio/component-interaction-audit.md) |
| [弹窗表单嵌套触发外层提交](lessons/react-portal-form-submit-bubbling.md) | Dialog 含 form 且位于外层 form JSX 内时，submit 沿 React 树冒泡触发外层提交；Dialog 移出子树修复；可点击卡片内全部按钮需 stopPropagation |
| [TanStack Hotkeys v0 集成踩坑](lessons/tanstack-hotkeys-v0.md) | 已实现：声明式注册、弹窗与拖拽独占作用域、Cmd+B 双触发消除；浏览器 dev 冲突警告不触发、同 scope 重复注册会都触发；补齐输入框焦点/组合期守卫与显式按键复位，系统 IME 物理终验另列 |
| [章节直接编辑与 AI 角色可用性](decisions/chapter-direct-editing.md) | 用户已确定并实施：AI 来源与生产权限分离；原位归属/声音编辑、自动合并保护、幂等与跨章刷新边界 |
| [真实章节制作后的流程简化](plans/chapter-workflow-simplification.md) | 已授权并实施：AI 结果直接可用、归属自动保存、就地处理声音、来源优先导入、统一播放与失败动作；完整验证边界见对应变更 |
| [不兼容数据库手动重置](../../openspec/changes/archive/2026-11-23-reset-incompatible-database/proposal.md) | 2026-11-21：在启动边界持有数据目录锁，显式确认后将 SQLite 归档并重启 |
| [AI 消费器注册冲突与恢复](lessons/ai-consumer-recovery.md) | 已定位快速重启的固定消费器名称冲突；实例独立身份与有退避监督，真实 SQLite 心跳故障注入验证无重复模型调用 |
| [开发构建的模型盘点哈希耗时](lessons/dev-model-inventory-hashing.md) | 原生采样定位未优化 SHA-256；宿主补齐依赖 profile 与盘点耗时日志，缓存完整性和窗口生成分别验收 |
| [Kokoro Metal 首段冷启动拆解](../desktop-studio/chapter-audio-validation.md#2026-12-01-kokoro-metal-首段冷启动拆解) | 第 54 章在 macOS release 的两组冷热对照。分开记录模型加载、首段合成、SQLite 和起播，旧调试采样定位到首次推理时的 Metal 着色器编译 |
| [角色分段正文与音频轨道](decisions/chapter-audio-workbench.md) | 已实现、中文原生样本已验（完整矩阵与听感待验）：原生样本使用旧角色列，现改为原稿内标记和浮条。另有底部逐单元进度与章节时间、独立停顿及 WAV 导出；自动化与原生听感分别记录 |
| [整章生成优先](decisions/chapter-generation-first.md) | 用户已确定：复用已有分析/绑定，先整章顺序生成与播放，再重做/采用/WAV 导出，随后助手工具卡；交互习惯待真实任务验证 |
| [章节音频混用模型](../../openspec/changes/archive/2026-11-30-support-mixed-chapter-models/design.md) | 已归档。逐单元冻结、同章顺序切换预置模型、跨模型换绑后按单元沿用及混合格式导出。实测范围见[章节音频验收](../desktop-studio/chapter-audio-validation.md#2026-11-30-同章混用预置音色模型)。 |
| [章内 CPU 模型缓存](../../openspec/changes/archive/2026-11-30-cache-chapter-cpu-models/validation.md) | 2026-11-30：相同冻结配置复用当前任务内的实例，备用槽位随内存压力释放。固定种子对照记录加载次数、首段、整章耗时和峰值 RSS。 |
| [章节音频的局部重做与版本采用](decisions/chapter-audio-versions.md) | 已实现，2026-11-24 macOS/Kokoro 单章已验，主观听感单列。派生任务只沿用原文范围与实际声音一致的单元，其余重做；采用是版本级，重录先待采用；停顿按锚定边界继承。2026-12-12 补充重录提交竞争和 SQLite v26 的单元配置边界，取代历史任务列回退。含 SeaORM 未标记字段不写库、同秒版本按插入顺序排序等非直观约束 |
| [Hub 缓存与应用数据分离](decisions/hub-cache-separation.md) | 固定资源直接读取 Hub，持久数据与应用缓存独立配置并在重启后切换；本次不删除共享模型，记录 macOS 原生检查与平台边界 |
| [章节音频第一阶段](../../openspec/changes/chapter-audio-generation/proposal.md) | 已实现、未完成验收：合成单元与生成前检查、顺序生成、持久化与中断恢复、整章播放；设计取舍见同目录 design.md，任务状态见 tasks.md |
| [章节音频工作台](../../openspec/changes/refine-chapter-audio-workbench/design.md) | 单音色与多角色共用合成和播放机制，任务、停顿与续跑身份按方式独立。底部常驻工具栏持有同一播放会话，播放键沿播放栏中线。 |
| [审阅与播放重构](../../openspec/changes/attribution-review-and-playback/proposal.md) | 已实现、真实窗口验收未做：归属审阅异常驱动（仅未知/歧义且未处理进待检查）、段首说话人标注、片段就近起播连播（单文件/串播双载体）与跟读高亮；交互形态的品类背书见[调研](../research/segment-review-and-playback-patterns.md) |
| [日志与诊断系统](../../openspec/changes/host-logging-and-diagnostics/proposal.md) | 已实现：tracing 统一管道、埋点与 TaleChime 规范化、诊断导出；分层与字段规范见 design.md D2；界面侧真实验收与完整冒烟闭环未做，[调研与验证状态](../research/logging-and-diagnostics.md) |
| [章节音频验收记录](../desktop-studio/chapter-audio-validation.md) | 自动化通过；真实 Kokoro 多音色整章（宿主层，含真实失败案例复现与修复复验）与真实目录下七类阻塞已验；用户日常应用提供进度/失败/定位的部分窗口证据，**系统化原生窗口验收未执行** |
| [原生窗口验收需要已解锁的会话](lessons/native-acceptance-needs-unlocked-session.md) | 已定位（macOS）：锁屏时 WebView 页面脚本暂停而 HMR 连接仍在，窗口内验收全部不可行；窗口被遮挡时脚本仍执行但动画时间线冻结，`keepMounted` 浮层会看起来「关不掉」；先确认会话解锁，用户不在时改做宿主层真实测试 |
| [工程助手上下文压缩](../../openspec/changes/archive/2026-11-23-compact-assistant-context/design.md) | 2026-11-21，Rig 0.47 手动及自动压缩，原聊天保留，摘要提交后可重启续跑 |
| [工程助手 AgentRun 持久化](../../openspec/changes/archive/2026-11-23-persist-assistant-agent-run/design.md) | 2026-11-21，主运行通过同一 run 和工具回执续跑。写入和回执原子提交，Rig 应答可在重启后从回执补齐 |
| [Rig 0.47 升级及 AgentRun 恢复边界](../../openspec/changes/archive/2026-11-23-upgrade-rig-agent-runtime/design.md) | 2026-11-21，模型轮由 Rig 驱动，领域阶段和会话由宿主保存。跨步骤工作流仍属助手驱动制作方案 |
| [对话内章节生成任务卡](../../openspec/changes/archive/2026-11-23-add-assistant-chapter-audio-cards/design.md) | 2026-11-30 已由[反馈与生成状态归属](../../openspec/changes/archive/2026-12-07-scope-workspace-feedback/design.md)替代。工程级生成进度和版本结果回到章节工作台 |
| [助手驱动制作方案](../../openspec/changes/archive/2026-11-30-assistant-guided-production/proposal.md) | 单助手从本章归属和配音推进到生成、播放。2026-11-30 在 macOS 对照验证按书同步、多角色自动选 Metal 和手选 CPU。[原生验收](../../openspec/changes/archive/2026-11-30-assistant-guided-production/validation.md) |
| [多角色听书自动音色匹配](plans/chapter-production.md#听书待办) | 2026-12-02 待办。先验证中文 Kokoro 的角色与音色匹配，以及两章之间的音色一致性。 |
| [选角 Todo List](../../openspec/changes/archive/2026-12-07-show-casting-todo/design.md) | 2026-11-26：用宿主 AG-UI 快照更新原列表。2026-12-15 [试听方案移到输入区](lessons/assistant-auditions.md)，步骤只展示进度。 |
| [选角试听审批](../../openspec/changes/archive/2026-11-19-add-casting-preview-approval/proposal.md) | 已接入，完整验收见变更任务。批量批准后由宿主合成并恢复选角，保留实际试听候选，显式确认后入库及绑定。见[调研](../research/casting-preview-approval.md) |
| [助手结果卡就地领域操作](../../openspec/changes/agent-card-direct-operations/proposal.md) | 已实现、桌面验收未做：三段式工具卡（结果区折叠态外可见、进度锚定调用旁），三专业任务结果卡就地试听/采用走既有幂等命令（选角复用角色中心面板、分章走结构操作族、归属走候选注册表）；选角进度由当前调用锚定，批准恢复后仍沿用原工具消息；见[验证](../../openspec/changes/agent-card-direct-operations/validation.md) |
| [录音分析与选角边界](decisions/automatic-voice-casting.md#录音分析与选角边界) | 2026-12-21，跨录音稳定性、Rust 量化验证、模型中心与绑定恢复。 |
| [预置描述与相似候选](decisions/automatic-voice-casting.md#预置描述与相似候选) | 2026-12-21，136 个预置的版本边界、离线相似分组与选角优先级。 |
| [真人声线比较](decisions/automatic-voice-casting.md#真人声线比较) | 2026-12-21，真人年龄段中心、22 个官方音色复测与 ECAPA 降权依据。 |
| [听感年龄与角色证据](decisions/automatic-voice-casting.md#听感年龄与角色证据) | 2026-12-21，分析原文锚点、年龄资格先于模型偏好、同句 Metal 试听与兼容边界。 |
| [按配音性别自动选角](decisions/automatic-voice-casting.md) | 2026-12-19 更新。Qwen 与 VoxCPM 共用预置画像，记录本机 19 个选角场景、个人音色临时授权和官方快照边界。[原创四声试验](../../openspec/changes/add-official-voice-packs/pilot-screening.md)覆盖双引擎同稿对照、跨进程合成、本机回读和混排辨声工具。[制作与分发](../../openspec/changes/add-official-voice-packs/production.md)记录独立音色 Dataset、分组路径、整库校验与正式发布条件。新增克隆模型顺序、连续合成内存预算、原包重发、重启后旧旁白沿用及 v3 库与包共用参考指纹的依据。AI 推荐按参考去重并保留其他角色的占用，改说明不换声，同 ID 换录音只使对应候选失效。新章升级普通自动绑定，保留人工选择、代读与历史录音。固定参考配合短语气词，降低对白串读风险 |
| [本机模型推荐与个性化选角](../../openspec/changes/personalize-tts-routing/design.md) | 2026-12-09：本机兼容性与已有合成证据决定准备建议，盲听和单条评价按实际产物影响后续自动选择。涉及角色一致性、冷／热耗时与验证范围。评审修正记录和当前验证见[验收记录](../../openspec/changes/personalize-tts-routing/validation.md) |
| [声音绑定真实验收](../desktop-studio/voice-binding-acceptance-2026-11-10.md) | macOS 隔离工程、GLM 真实选角/推理重试、VoxCPM Metal 设计入库绑定与恢复；撤回采用及显式忽略仍有缺口 |
| [声音绑定与会话配置审查](decisions/voice-binding-review.md) | 目录校验/删除竞争、选角工具注册与互斥、冻结证据与推理覆盖；领域查询与发布拆分，清理失效翻译和重复生成物，原生验收单列 |
| [专业任务工具收敛与效率验证](../desktop-studio/task-efficiency-validation.md) | 领域纯试算、原子候选与直接交接；类型化评测、独立输入绑定及完整计量，含双轴审查和真实对照边界 |
| [工程助手与专业任务](decisions/professional-ai-tasks.md) | 历史执行架构。现行单助手规格保留专业任务输入隔离、领域恢复和评测边界 |
| [分章Agent规范化](decisions/normalize-splitting-agent.md) | typed 分章工具、作用域、失败事实、SSE 错误与取消、原子候选发布。历史：2026-11-18 外层改为 Rust 状态机。2026-12-02 状态机由[工程助手直接分章工具](../../openspec/changes/archive/2026-12-07-replace-assistant-with-rig-ecs/design.md#工程助手的领域工具)替代 |
| [后端类型边界](decisions/typed-backend-boundaries.md) | 工具参数/Schema同源、typed Tool拒绝计数、格式6阶段检查点、SeaORM查询与原子JSON保存 |
| [选角试听工具校验回归](../../openspec/changes/archive/2026-11-19-add-casting-preview-approval/validation.md#选角工具-schema-与修复回归) | 2026-11-18 候选对象 Schema 同源、错误位置与示例、三次失败停止。复用章节归属分析的工具验证经验 |
| [正式架构收敛](decisions/production-architecture.md) | 删除退役JSON/ECS、一次性脚本与归档；按纯核心/运行时/阶段/发布/观察收敛，保留正式评测 |
| [章节归属分析正式接入](decisions/chapter-agent-production.md) | 已接入原生Rig Agent、独立只读预审、窗口级恢复、脱敏可观测和正式代码评测；思考按供应商能力默认最低、前端可改；真实两例冒烟/子agent复核，原生桌面另验 |
| [单一章节工作台与工程助手](decisions/unified-project-assistant.md) | 单一阅读器与工程助手会话、固定运行目标、右栏视图切换与工作台和角色中心共用的斜杠命令；验收边界见融合记录 |
| [统一章节工作台与工程布局](decisions/unified-chapter-workspace.md) | 上一阶段：双模式与独立助手已由单一工程助手替代；工程侧栏和阅读保护继续适用 |
| [选区 AI 归属建议](../../openspec/changes/archive/2026-12-07-add-selection-attribution-suggestion/design.md) | 原文选区进入工程会话草稿，发送后主助手限于选区及章内附近上下文，授权采用复用原有局部编辑。 |
| [群体台词归属与配音](../../openspec/changes/archive/2026-12-07-add-group-speaker-attribution/validation.md) | 2026-11-30 已实现。章内身份独立于音色，群体默认沿用工程旁白，可以显式覆盖。宿主、浏览器及 macOS Kokoro 验证记录见链接。 |
| [正文手动归属](../../openspec/changes/add-manual-speaker-attribution/validation.md) | 原文 UTF-8 选区、原子建角和归属修订。后发分析覆盖时提示，过期分析保留新归属。 |
| [章节归属工作流决定](decisions/chapter-attribution-workflow.md) | 首次初稿、重分析候选、角色身份与坐标/提示边界；原生和真实模型验收单独记录 |
| [章节归属分析交付](../desktop-studio/chapter-analysis-validation.md) | 已实现并通过自动化与 macOS 原生公开样本闭环；含实际模型错误、Schema/prompt 修正、撤回/迟到保存修复、用量与未覆盖平台 |
| [紧凑校对与原样显示](decisions/source-whitespace-presentation.md) | 用户确认后已实现：紧凑模式隐藏空白行，保留精确行号与跨空白复制/引用、显示切换锚点与选区；2026-11-12 补齐正文装饰排除与选区坐标浏览器回归；14 项源窗口/空白测试与浏览器验证，保留[调研依据](plans/source-whitespace-presentation.md) |
| [章节制作后续规划](plans/chapter-production.md) | 2026-11-23 更新：单章收尾后先通过 GitHub Actions 发桌面包，随后同批交付「音频制作」页与多章批量生成，再补迷你播放器和助手跨步骤推进 |
| [首个桌面版本的分发与更新](../../openspec/changes/release-desktop-app/design.md) | 2026-11-26 完成方案。首发拟采用 Apple Silicon DMG（CPU 与 Metal）、Windows x64 NSIS（CPU 与 CUDA）、GitHub Release 和 Tauri Updater，覆盖候选升级演练、发布内容与正式版安装包验收。Windows 原生 CI、两目标 Release 和应用内更新已接线，历史 RC 8 预发布曾提供三个安装包并验证更新签名，macOS 真机及 Windows 托管环境已验证 RC 7 → RC 8 安装和重启，NVIDIA 真机与平台签名进展见[记录](../../openspec/changes/release-desktop-app/validation.md)。 |
| [有声漫画承载方式决策](decisions/audio-comics-hosting.md) | 已拍板：留在 CastGlean 内实现，不另起项目、不做 Mihon 插件；立项仍待 spike 验证 |
| [LLM 通信与分章恢复的踩坑记录](lessons/llm-transport-and-recovery.md) | 已验证：本机代理、协议结束、工具计数、恢复订阅与原文完整覆盖 |
| [组合框快速选择的高亮时序](lessons/combobox-fast-selection.md) | 角色候选在无高亮时保留搜索；浏览器验证，真实输入法和其他组合框待核对 |
| [章节结构写入恢复](lessons/structure-write-recovery.md) | 工程会话冻结原请求、已确认后只读；真实原生故障和跨进程恢复未验 |
| [本地存储重构的 Windows 验证](lessons/local-storage-windows-validation.md) | 已验证（Windows）：本地工程、不可变来源、共享会话/Worker/订阅与真实桌面闭环；含临时音频锁、测试 manifest 和初始化失败修复；其他平台及真实模型质量未覆盖 |
| [分章工作台界面边界与验证](lessons/chapter-splitting-workbench.md) | 历史记录：旧独立工作台及夹具已移除；当前路由由 ImportedWorkspace 承担，适用回归已迁入 Playwright；隔离 IPC 不证明真实桌面交互 |
| [分析修订与工程修订不可互传](lessons/analysis-vs-project-revision.md) | 已修复：角色中心绑定/画像/采用曾误传分析修订致宿主 Conflict；分析域与工程域命令的期望修订来源不同，传参前核对宿主命令锁哪张表 |
| [章节 WAV 原位导出](../desktop-studio/chapter-audio-validation.md#2026-11-30-章节-wav-原位导出) | 2026-11-30：按条目计数会在长片段内停滞，改按 PCM 帧报告并缓冲写入；macOS 使用 AppKit 选中导出文件。已验证原位进度、取消重试和 Finder 选择 |
| [展开与折叠的布局稳定分流原则](decisions/layout-disclosure-patterns.md) | 已定案：参考型→Popover、编辑型→就地替换、长文→accordion 带动画、异步→滚动流追加、状态→顶部横幅；角色中心已落地，含全站扫描结论与调研依据。2026-12-21 官方音色的共享说明收进工具栏的说明图标 |
| [Lingui 宏只认本作用域解构出的 t](lessons/lingui-macro-scope.md) | 2026-12-21：把 `useLingui()` 的 `t` 当参数传给其他函数时，模板字符串不被提取也不报错；组件外文案用 `msg` 描述符，新增文案后核对缺失计数 |
| [分章原文连续虚拟阅读](decisions/continuous-source-reading.md) | 已实现：章内前后自动补读、章末显式切章、可变高度块与有界缓存，保留跨块复制/引用和精确定位；11 项窗口测试与浏览器回归通过，原生另验 |
| [目录、问题定位与稳定检查器](decisions/directory-and-inspectors.md) | 已实现：虚拟分卷树、柔和选中/对称留白/居中空状态、加宽目录与单行图标标签/常驻范围搜索（独立查询与滚动）、统一序号定位、紧凑章末、单行图标阅读工具/Info 元信息/正文显示选项集中在菜单与完整本地检查空状态、固定本地问题入口与全应用附加浮层；大目录及实际路由浏览器验证，原生另验。[目录首次点击焦点](decisions/directory-and-inspectors.md#2026-12-03-目录首次点击焦点) |
| [分章工作台交互减负](decisions/chapter-workbench-interaction.md) | 已实现并经浏览器验证：一键检查、按需信息、明确行号跳转与阅读位置；含 NN/g、GOV.UK、Vercel 指南取舍 |
| [分章清洗与跨来源目录](../../openspec/changes/clean-chapter-structure/design.md) | 2026-12-08：四个 TXT 已通过 macOS 原生窗口的确认排除、恢复、每组 100 改 50 和跨来源显示验收。见[验收](../../openspec/changes/clean-chapter-structure/validation.md#macos-原生窗口) |
| [全量浏览器回归失败的定性](lessons/e2e-baseline-and-load-sensitivity.md) | 已验证（macOS）：13 项失败经基线复跑与 CPU 占满实验分为 11 项存量、2 项负载敏感；判定回归以基线同一行同一原因为准，清单随提交变化需重新核对 |
| [模型设置与列表容量](decisions/model-settings-listing.md) | 已实现：草稿查询、容量边界、供应商品牌标签与同页草稿、Coding Plan 预设、搜索与批量选择模型、详情单按钮诊断。标签经中英、亮暗与窄窗口浏览器回归及 macOS 原生切换，真实账户与套餐权限待验 |
| [资源列表的统一骨架与分页](decisions/resource-list-layout.md) | 2026-12-31 补充模型详情关闭和跨页返回的历史规则。2026-12-09 已实现：模型中心与音色中心四处列表共用工具栏、列表区、底栏，数字页码分页、分段图标切换视图、详情保留弹窗（三项用户决定）；状态按是否需要关注分级、行底进度用背景渐变；含被否决方案与回归修正记录。2026-12-10 补充音色中心骨架位置、结果区空态居中与刷新保留策略。2026-12-21 补充任务记录与说明图标跟在工具栏之后的落位。Chromium 回归与无头 WebKit 截图已核对，macOS 原生窗口未验 |
| [朗读模型的推荐呈现与自动选择顺序](decisions/speech-model-order.md) | 2026-12-19 更新。中文预置与参考克隆分开选择，记录 Qwen 1.7B 和 VoxCPM 的适用条件、连续合成峰值与 CPU 取舍，区分 AI 选角和即时合成的内存条件 |
| [TTS 新模型与新趋势调研](../research/tts-new-models-and-trends.md) | 2026-12-21 调研，未做模型实测：按 HF 一手数据核对，已集成的七个后端都是各自家族的最新开源版，中文系开源主线未变；列出许可宽松的新候选、llama.cpp 与 audio.cpp 运行时格局、Artificial Analysis 榜单快照与许可分化；记录 OmniVoice 权重为 CC-BY-NC、与 TaleChime 许可记录不一致，待另行核对 |
| [音色特征分析模型调研](../research/voice-trait-analysis-models.md) | 2026-12-21，22 个官方音色的分类与跨录音复测、104 位普通话说话人的年龄排序对照。首期设计标签与听感可能不一致。后续原生实现和真人样例实验以文末记录为准。 |
| [ParaSpeechCLAP 与同类对比模型调研](../research/speech-text-contrastive-voice-models.md) | 2026-12-21 调研并用同一批 22 个官方音色实测（无人工听感标注）：语音-文本对比模型分风格专用（ParaCLAP、ParaSpeechCLAP、VoiceCLAP）、通用（LAION-CLAP、CLAP2）与全模态嵌入三层；性别 21–22/22，按「中年 − 年轻」提示差值区分设计成熟与青年时 CLAP2-M 的 AUC 0.85（speaker-age 为 0.66），用设计描述检索音色 CLAP2-M 前五 17/22；原生标签在中文 TTS 声上退化，御姐音／萝莉音仍给不出，中文提示只稳到性别与粗声区。建议作排序与校验工具，未拍板 |
| [傲娇桌面效率伴侣市场调研](../research/tsundere-desktop-companion-market-feasibility.md) | 2026-12-24 调研完成，未立项、无产品实测：国内桌宠与 AI 桌宠格局（Steam 国区数据、逗逗、QQ 宠物回归、米哈游桌面陪伴产品关服）、《人工智能拟人化互动服务管理暂行办法》第二条对工具型产品的豁免、草案技术主张逐项核查与成本；企划草案在 [docs/proposals](../proposals/tsundere-desktop-companion/README.md)，不属于 CastGlean 范围 |
| [官网首屏离开视口后仍在绘制](lessons/hero-animation-visibility.md) | 2026-12-27，跳到试听区后，画布恰好贴着视口边缘。通过相交面积和实际绘制次数检查动画是否停止。 |
| [判断布局前先让动画结束](lessons/settled-screenshots-before-judging-layout.md) | 2026-12-09 已验证：截图截在弹层入场或菜单退场的半途会误判布局，面板内的悬浮按钮会被当成被折叠的控件；判断前等动画结束或读 DOM 盒模型。2026-12-15 补充按钮反馈后的最终几何断言 |
| [资源列表的排版、表格与分页调研](../research/resource-list-layout-and-pagination.md) | 2026-12-09：四处列表现状审计、可复用的 shadcn 官方件、GitLab/Primer/Carbon/Atlassian/MUI/Ant 的分页规定与同类产品做法；方案已拍板并实现，见上方决定记录 |
| [全应用控件与交互一致性](decisions/desktop-interface-consistency.md) | 已实现：四档语义圆角、共享搜索、创建与设置减负；128 组中英亮暗/运行环境/页面检查和真实组件计算样式通过，原生桌面另行验收 |
| [桌面上下文栏与任务流程减负](decisions/desktop-workflow-layout.md) | 已实现：替代标题说明式页头、集合操作集中、连续创建/选文件、紧凑表单/候选分区；含 Apple/Atlassian/Carbon 调研与取消/重试、键盘、128 组页面检查；分章已并入窗口顶栏，补充实际路由的两侧面板与 8 组布局验证；2026-11-14 侧栏收敛为纯目的地导航并统一「新建工程」命名 |
| [会话模型、上下文用量与默认限制](decisions/ai-conversation-controls.md) | 已实现：移除正常会话固定配额、真实服务商 token 用量、可选窗口/输出参数和直接切换下次模型；190 项宿主测试/Clippy 与浏览器回归通过，原生 UI/真实厂商另验 |
| [归档时增量规格与主规格的层叠](lessons/openspec-archive-spec-layering.md) | 2026-12-07：主规格只含已归档变更的增量；MODIFIED 整条替换，归档前按能力排时间线，逐条决定并入、替换或三方合并。列有 20 个活动变更里 31 处尚未对账的增量 |
| [FigCraft 生态调研](../research/figcraft-ecosystem.md) | 2026-11-19 调研完成：库/server/插件机制、官方公共服务器限制、无社区库索引的现状与法律边界；headless 验证等待实测项。由此产生的独立项目企划在 [docs/initiatives](../initiatives/figcraft-library-registry.md)，不属本知识库 |

前端测试迁移与验证边界见 [前端测试分层与迁移](decisions/frontend-test-organization.md)。

## 怎么使用

开始工作时先找相关条目，再核对所属主规格、活动变更和当前代码；不要把历史记录直接当作当前行为证明。已有领域文档保留原位置，知识库通过链接建立入口，不为统一目录而移动所有文档。

| 目录 | 适合保存的内容 | 应保留的边界 |
| --- | --- | --- |
| `plans/` | 阶段目标、依赖、下一步与待验证问题 | 规划不代表已批准或已实现；执行任务归 OpenSpec |
| `decisions/` | 问题背景、备选方案、取舍、影响与重新评估条件 | 具体功能设计仍归所属 spec；有实际决策时再创建文件 |
| `lessons/` | 可复现故障、原因、修复和预防方式 | 区分假设、自动测试、真实验收及未验证平台 |

每条记录保持简短，包含：日期与状态、适用版本/平台、问题或目标、原因与选择、验证证据、相关链接，以及尚未解决的问题。只有简单结论时，不必机械地拆出全部章节。

在解决问题的同一改动里更新记录与索引。新结论替代旧结论时，标明替代关系并更新现行文档；跨功能复用的做法提炼到 `docs/engineering.md`，长期必须遵守的短规则再提炼到 `AGENTS.md`。不把案例全文复制成规范，不用新增笔记代替修复源码。

不收录密钥、私人小说、模型文件、运行产物和整段日志。证据尽量链接公开合成测试、源码、规格、提交或经过整理的验收报告。

## 助手执行架构

- [Rig ECS 替换设计](../../openspec/changes/archive/2026-12-07-replace-assistant-with-rig-ecs/design.md)（2026-12-02）。采用官方会话日志、子 agent 与压缩插件，Tauri 保有领域权限和播放调度，SQLite Store 与 AG-UI 适配留在应用内。分章、归属、选角和收听直接注册给工程助手。日志续写使用同一宿主租约，领域结果与发布事务绑定。验证进度以变更任务为准。

- [工程助手活动时间线](../../openspec/changes/archive/2026-12-03-refactor-assistant-activity-timeline/design.md)（2026-12-03）。在 Rig 阶段间保存有序转录，重启复用原回复。实时与恢复共用 AG-UI 快照，子任务协议生命周期随根运行结清。跨层帧回放和 macOS 中英亮暗原生矩阵已验。[验证记录](../../openspec/changes/archive/2026-12-03-refactor-assistant-activity-timeline/tasks.md#验证记录)

## 当前边界

- 已交付：本地导入/分章、章节角色与归属闭环、统一工程助手。现行要求见主规格，验证入口见本索引；较早 UI 记录保留当时证据，已标明后继方案。
- 仍有未完成任务：音色中心、TaleChime 集成，以及各界面变更尚未执行的原生窗口验收，保留对应活动变更；不以其他功能验收代为勾选。被后续方案取代的变更（`redesign-visual-system`、`introduce-spacing-system`、`migrate-ai-elements-shadcn`）已于 2026-11-23 标注替代关系后归档，未执行的原生核验不代为勾选。
- 2026-12-07 归档 14 个任务全部完成的变更（`archive/2026-12-07-*`），其增量规格已并入主规格，活动变更剩 20 个。尚未执行的原生窗口、其他平台、读屏、输入法与人工听感验收汇总在[统一验收清单](plans/native-acceptance-checklist.md)。归档时的规格层叠约束见[教训](lessons/openspec-archive-spec-layering.md)。
- 声音绑定与 AI 选角建议已按 `bind-character-voices`（2026-11-10 归档）交付：schema v4、原子提交工具的选角任务、描述必填与反向引用。其上叠加 `restructure-character-center`：角色中心主从布局、列表绑定状态、选角会话入口（推荐绑定音色、AI 设计音色和自定义要求）、结果卡审阅直达与设计候选预选绑定；macOS 原生与真实模型主链已验；建议撤回与显式忽略尚未实现，原归档勾选已补纠正说明，活动重构变更保留未完成任务。
- 整章顺序生成与连续播放：宿主和前端已实现；后端处理文本，续跑比较冻结的模型资源和文本算法身份。原生窗口与人工听感尚待验收，见[验证说明](../desktop-studio/chapter-audio-validation.md)。角色分段、底部轨道、停顿与 WAV 导出已按 `chapter-audio-workbench` 实现并通过自动化验证，原生待验。局部重做、重录与版本采用已按 `add-chapter-audio-redo-and-adoption`（2026-11-23）实现并通过宿主、浏览器和 macOS Kokoro 单章验收，取舍见[决定](decisions/chapter-audio-versions.md)。
- 统一日志与诊断（`host-logging-and-diagnostics`，2026-11-11）：宿主/前端/引擎事件统一进平台日志目录的滚动文件（隐私红线：只记 id 与度量），设置页可导出诊断包；真实应用冒烟实证了落盘、log→tracing 汇入、panic 记录与 `--verbose` 性能事件，界面交互与"生成→导出"闭环待窗口验收。
- 后续候选：整书批量、读音与演绎；漫画与小模型训练调研不是已启动功能。
