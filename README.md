# TaleTwill · 织声

[官网与试听](https://yexiyue.github.io/taletwill/) · [官网源码](website/README.md) · [品牌规范](docs/brand.md)

![TaleTwill · 织声，纸艺猫头鹰正在对着麦克风读书](assets/brand/readme-cover.png)

用本地语音模型把 TXT 小说做成多角色有声书。选好旁白就能开始听，也可以为角色选声、重录某句台词，最后导出整章 WAV。

**织声原名 CastGlean（拾角）。** 0.3.0 起使用新名称和图标。升级前请备份工程。

**[下载 TaleTwill 0.3.0](https://github.com/yexiyue/taletwill/releases/tag/v0.3.0)** · [macOS Apple Silicon](https://github.com/yexiyue/taletwill/releases/download/v0.3.0/TaleTwill_0.3.0_aarch64.dmg) · [Windows x64](https://github.com/yexiyue/taletwill/releases/download/v0.3.0/TaleTwill_0.3.0_x64-setup.exe) · [SHA256SUMS](https://github.com/yexiyue/taletwill/releases/download/v0.3.0/SHA256SUMS)

0.3.0 的 Mac 应用使用临时签名，未经 Apple 公证。Windows 应用和安装器未签名。Gatekeeper 或 SmartScreen 可能拦截安装。两个平台的应用内更新均使用正式渠道的独立密钥签名。候选版工程不会自动迁移，请先备份数据。

## 快速开始

1. 在模型中心准备朗读模型，在音色中心试听并下载喜欢的声音。
2. 拖入一本 TXT 小说，确认书名、编码与分章。
3. 选择旁白，打开第一章，点击「开始听」。首段生成后即可播放。

### 用官方音色朗读

1. 在「音色中心 → 官方音色」试听并下载喜欢的声音。已有官方原包时，可在「导入音色包」里多选 `.voice` 文件。模型权重需单独准备。
2. 导入 TXT，打开「工程角色 → 旁白」，选择本地音色并绑定。克隆音色可选择已就绪的朗读模型，例如 IndexTTS 2.5 或「Qwen3 1.7B · 克隆」。其他角色也可以分别选声。
3. 回到「章节制作」点「开始听」。「本书音频设置」和「工程角色」共用旁白。选择库音色后可指定朗读模型，应用后用于新生成，已采用的录音会保留。要导出当前版本，在「制作结果」点「导出 WAV」。

[首批 22 个中文音色](https://huggingface.co/datasets/yexiyue/castglean-voices)只允许非商业用途。公开分发、试听、参考克隆与合成须署名 CastGlean 并标明 AI 合成。请阅读[使用条件与适配记录](openspec/changes/add-official-voice-packs/first-edition.md)。

### 音色克隆

从「音色中心 → 创建音色 → 音色克隆」录制自己的声音，或导入获授权的音频。录音最长 60 秒，可以暂停或重录。一次最多导入 8 个文件，导入时可取消。导入或录音后会建议一个可修改的名称并自动分析，有本地识别模型时自动转写，也可手填。已有文稿时可选「先填写文字」。最多推荐 3 段，可先试听再应用，确认只有同一人在说话。需要调整首尾和音量时展开「精细剪辑与音量」。选段后请先应用或重置。切换同批录音会保留各自的转写和已应用的剪辑。首次设置也可以直接去克隆或浏览官方音色，导入书籍仍可跳过这些操作。

核对转写、声音描述和使用授权后，点「继续试听与保存」。可使用推荐模型试听，展开「模型与试听设置」还可以用同一段文字对比两个兼容模型，切换原声与合成结果，或单独收藏试听。无需试听或评价就能保存到音色库。保存后可选书，确认旁白或角色后再应用。也可从书中发起克隆，直接返回会保留原绑定。

同一人的另一段录音可在候选上选「添加到已有音色」。打开音色详情的「参考版本」，可试听、替换、改名、恢复默认或单独导出。替换会保留旧版。要让角色按情绪切换，先生成并播放试听，分别确认默认版和情绪版，再指定情绪，在绑定模型时勾选「按情绪切换参考版本」。未匹配的段落使用绑定时的默认版。改动不会重写旧绑定和已有录音。

参考录音留在本机。描述默认使用本地模板，逐段授权并主动生成时，才会向已配置的语言模型发送转写前 120 字、所选特征、音高、语调、频谱和估计的年龄段与性别。更换素材后需重新授权。使用分析开启时，开发版在本机核对首次创建后七天内实际播出的参考版本，分别统计首个和任一新音色的正文开播、累计五分钟和复听。上报仅含操作、质量分档和里程碑等有限字段，不含录音、朗读内容、输入设备名称、音色标识、文件路径或播放位置。关闭使用分析会清除本机归因记录。[开发与验收进度](openspec/changes/build-voice-cloning-studio/implementation.md)单列原生录音测试和未交付功能。

### 功能概览

从首页拖入单本 TXT 后可核对书名、编码和导入方式，确认整本导入后进入首章。默认「开始听」使用可用旁白，首段生成后开始播放；书架可恢复上次播放位置。缺少可用旁白时根据正文语言和本机设备提供模型准备建议。角色选角可对同一段文字盲听两个候选；试听和章节重录的本地反馈用于后续自动选择。自动选择朗读模型的顺序可在设置的「朗读」分区查看、拖动调整或恢复为系统排序，默认旁白、未绑定角色与首次准备推荐共用这一顺序。[个性化路由规格](openspec/changes/personalize-tts-routing/design.md)

当前已实现本地工程与来源管理、分章和章节归属分析、声音绑定、整章顺序生成、片段起播与连续播放，以及日志和诊断导出。「制作结果」可查找任意章节，并将已采用的旁白或多角色录音导出为 WAV。原文保持不变；章节任务冻结模型与文本语义身份，相同输入和版本才可续跑。归属分析按窗口恢复，分析与预审都完成的窗口可复用。

Kokoro 使用 g2pW 中文多音字预测和英文神经未知词后备。已完成自动化检查、本机真实模型样本及中文原生的导入→分析→整章生成→停顿 WAV 导出样本；**完整原生界面矩阵、人工听感和其他平台验证仍待完成**。正文归属标记、底部片段轨道、独立停顿与 WAV 导出已实现并通过自动化验证。修改归属或音色后的局部重做、同输入重录与版本采用已实现。2026-11-24 用真实 macOS 窗口与 Kokoro 验证了修正、重做、同段对照试听、采用、重启和 WAV 导出。主观听感单列。见[单章验收](openspec/changes/add-chapter-audio-redo-and-adoption/validation.md#macos-原生流程验收2026-11-24)。

正文支持框选原文，为选区选择已有角色或新建角色并保存，可在未配置 AI 时独立使用。多角色生成前检查会列出尚未标注的原文，也可在确认后将本章剩余未标注段设为旁白。分析以发起时的归属修订为基准，后发分析更新人工归属时会在结果中提示，用户可撤回。

章节检查器支持把同一场景的多条台词归到群体，分别标记齐声和匿名发言。群体默认沿用工程旁白音色，可另设群体音色或单句覆盖。真正未知和歧义继续进入归属检查。[群体台词验证](openspec/changes/archive/2026-12-07-add-group-speaker-attribution/validation.md)

2026-11-26：主助手与分章、归属、预审和选角共用 AG-UI 回复与 assistant-ui 渲染。可见思考用行内状态显示，章节归属结果可从回复直达原文片段。验证范围见[统一助手会话](openspec/changes/archive/2026-12-07-unify-assistant-conversations/validation.md)。

用 AI 比较音色时，输入区会直接展示[试听方案](openspec/changes/streamline-assistant-auditions/validation.md)。已就绪的候选默认选中，点「生成」即可试听同一段文字。需要时可以取消勾选、单独改写或退回。进度在会话中更新。生成后可直接试听各角色的首选，点「采用」才会绑定。展开角色可查看其他候选、盲听、画像和设计。重新打开会话时，回听和采用已有录音无需等待语音模型盘点。

助手正文与思考、工具步骤按发生顺序交错，相邻的思考与查阅、执行操作收成一行，展开长组可在组内滚动查看全部操作。子任务和结果卡独立呈现。单个工具的长输出可在详情内滚动。正在执行的最新工具用文字扫光标出，折叠分组后仍可看到调用名称。本轮末尾显示运行状态和计时，运行中可以发送补充。上翻接近历史起点时自动加载较早的消息。成功结束后，最后的总结和结果卡保持可见，先前的说明与步骤可从总结上方的「用时」展开。输入操作区固定在底部。普通问题用「返回回答」定位。试听方案可以收起，展开后操作按钮固定在底部，长列表独立滚动。模型选择支持搜索，用量和错误状态来自宿主。可审阅的结果与审批各用一层浅底卡片，回复和任务过程使用会话底色。见[助手界面层级](openspec/changes/archive/2026-12-07-refine-assistant-hierarchy/design.md)。

章节工作台通过右栏页头的标签切换 AI 助手和片段属性。新建会话、会话切换和分析版本等功能位于页头右侧，窗口顶栏负责收放右栏，左侧常驻前进和后退按钮，支持在章节制作、工程角色与制作结果之间往返。章节工作台和工程角色页的助手共用 `/` 菜单，提供分析本章角色、检查分章、推荐绑定音色和 AI 设计音色。见[工程助手快捷命令](openspec/changes/restructure-character-center/specs/project-assistant/spec.md)。

「检查分章」可审阅与确认排除文件头广告和只有重复标题的空章，有正文的重号可定位核对。「目录选项」可访问本地检查和恢复，并可开启按章号分组。无卷章节默认跨 TXT 连续显示，分组章数默认为 100，可填写。见[分章清洗验收](openspec/changes/clean-chapter-structure/validation.md)。

目录点标题浏览正文，点播放位收听该章；缺音频时可生成并在首段可听后切播。章节菜单提供从此章连播、仅生成、加入队尾、调整优先级和收听进度。目录还可筛选、定位、查看最近收听，并从「目录选项」管理本书录音空间。底部「连播队列」可指定起止章或数量，追加范围、跳过、移除、清空未完成项和重试失败项。也可对助手说「从本章连续听三章」。

本书音频设置的「自动播放下一章」控制章末接播。「提前生成」默认关闭，可按书选择 1–20 章，可能使用在线分析额度。暂停收听不取消已提交制作，睡眠定时可同时停止在播书的生成。移出队列保留音频，清理录音须单独预览和确认。详见[个人收听管理](openspec/changes/manage-personal-listening/design.md)。

只想听当前章时，可以对工程助手说「我想听这章的多角色版」。也可以在多角色播放栏点「分析角色并播放」。已有归属时，结果卡与播放栏都能「自动配音并播放」。系统优先复用已采用且可读的录音，缺归属才分析，缺音色时自动分配。暂时无法判断说话人的片段由旁白代读，原始归属仍可精修。已有分析时从工作台开听无需再选对话模型。只有请求分析时，保存归属后停下。[单章收听验收](openspec/changes/unify-chapter-listening/validation.md)

「设置 → 朗读」可选音质优先、均衡或速度优先，旁边显示当前选择依据。手动顺序和有效反馈优先。暂无满足条件的听评与实时率对照数据，默认均衡。起播时间只表示首段等待时间，兼容性验证不代表听感评分。[朗读偏好与验证范围](openspec/changes/add-official-voice-packs/routing-validation.md)

中文书使用均衡档且缺少对照数据时，若本机有合适的 Metal 设备和可用内存，优先考虑通过兼容性验证的 Qwen 1.7B CustomVoice 和 VoxCPM 2。Qwen 的默认男声空闲时可用于配角。VoxCPM 提供独立旁白和 8 种角色声音。章节语言不明确时，系统不会自动给新角色分配这批中文参考声音。第一次使用某条角色声线时会在本地准备，之后可直接复用。用户在「设置 → 朗读」指定的模型顺序、手选音色和已采用的选角决定都保留。已录好的章节不会因安装新模型而自动重录。[角色声音验收](openspec/changes/prefer-expressive-role-voices/validation.md)

想比较音色时，先点正文中的一段。片段属性、群体配音和本书旁白的「生成试听」都会读这一段，长段最多读前 500 个字。从这里发起 AI 选角，换章后仍用发起时的文字。试听不会改写正式录音。[段落试听验收](openspec/changes/anchor-voice-auditions-to-paragraphs/validation.md)

音色库已支持[本地听感分析](tools/voice-traits/README.md)。22 个官方音色可直接按听感搜索。在音色库点「选择」并勾选录音即可批量测量音高、语调和高频。在「模型中心 → 分析模型」可分别下载 ECAPA-TDNN 和 AISHELL-3 真人声线特征库，回到音色库重新分析即可比较年轻感和成熟感。性别和听感年龄分类器仍可独立下载，桌面运行无需 Python。详见[模型对照与局限](docs/research/voice-trait-analysis-models.md)。

## 技术栈

中文章节对 Qwen、VoxCPM、Nano、Kokoro、MOSS Realtime、OmniVoice、IndexTTS 和 CosyVoice3 统一规划连续朗读单元，合成后压缩过长的内部静音。可在模型中心的分析模型中下载 WeTTS Baker 辅助长句断句，Nano 可通过本地回读复核漏读。见[安装与适用范围](docs/knowledge/decisions/narration-boundaries.md)。

0.3.0 已加入[应用更新第一阶段](openspec/changes/streamline-desktop-updates/implementation.md)。支持更新的构建会在启动后检查新版。点击设置齿轮进入「关于」，可查看本机更新大小与发行说明，自行下载、取消或稍后安装。下载过程中可继续工作。再次启动后需联网复验，任务结束也不会自动重启。

工程助手、分章、归属分析与预审、选角共用 Rig ECS 0.47.1。宿主通过 SQLite 保存 Rig 日志和消息转录，并经 Tauri IPC 投影 AG-UI 快照。工程助手每轮最多派发 8 项任务，同时执行 4 个模型请求。回复中的活动组按发生顺序显示思考、工具与子任务。点击委派行可进入子任务的只读会话，沿嵌套任务逐级查看和返回。输入区上方的子任务目录按运行中和已结束分组。运行中的任务支持定向追问和单独停止，追问回到主输入框并显示接收者。点击会话标题可搜索、切换或新建会话。已完成的回复可从「更多」分叉。[活动时间线规格](openspec/changes/archive/2026-12-03-refactor-assistant-activity-timeline/design.md)

**从 RC 14 升级前请备份候选版数据目录。** 升级会清除旧工程助手会话和运行记录。详见 [RC 16 升级说明](.github/release-notes/v0.2.0-rc.16.md)。

工程助手统一解释自由输入。明确的分析操作和助手工具复用同一章节服务。固定列表一次可指定 1 至 8 章，宿主最多并行处理 4 章。单章与多章朗读共用收听批次。批次可以在后台补分析，无需创建会话或用户消息。[执行边界](docs/knowledge/decisions/assistant-chapter-jobs.md)

数据库 v27 的 `chapter_emotions` 表保存章节级[朗读语气覆盖](docs/data-format.md#朗读语气覆盖)（文档 v2，旧 v1 手动情绪文档自动忽略），从 v26 升级时只建表。v26 统一了单音色和多角色的[章节音频配置](docs/data-format.md#章节音频)。升级保留原录音和媒体引用。旧格式不能续跑、重录或逐段沿用，需要时请生成新版本。

数据库 v25 新增章节分析任务。v24 升级保留已有数据，旧的专业会话不再出现在工程助手列表。v24 保存工程助手的当前计划与待发送队列。输入区可查看有序计划和调整队列，会话切换器可定位待答或待审批的会话，子任务可打开已发布的产物。数据库 v22 增加本地语音反馈、耗时和盲听会话，v23 从实际起播记录试听。旧比较保留投票，重新试听两段后可更改投票；v19、v20 升级时仍执行有序转录所需的旧助手会话和运行记录清理。更早的数据库可在启动提示中选择「备份并重置」。[数据格式](docs/data-format.md#本地数据库)

2026-11-17：桌面工程助手与专业任务前后端已切换为 AG-UI + assistant-ui，继续使用 Tauri IPC。SQLite v9 保留工程和领域结果、隔离旧任务。2026-11-30，Rust 升级到 `ag-ui = 1.0.0`，关闭默认特性并使用类型化消息投影。类型实测见[调研](docs/research/ag-ui-adoption.md)，实施范围见 [OpenSpec](openspec/changes/rewrite-agent-ag-ui/tasks.md)，自动化、真实模型和原生桌面边界见[验证记录](openspec/changes/rewrite-agent-ag-ui/validation.md)。


- 桌面框架：Tauri 2（系统 WebView + Rust 宿主），选型依据见 [docs/desktop-studio/technology-choice.md](docs/desktop-studio/technology-choice.md)
- 前端：React 19 + TypeScript + Vite，TanStack Router 文件路由。UI 采用 shadcn/ui 源码组件、Base UI 原语和本地打包的 IconMCP 图标。包管理器为 pnpm。
- Rust 宿主：`src-tauri`，负责工程持久化与后台任务；选角、声音映射、候选与导出随产品功能落地
- [行内试听](openspec/changes/standardize-studio-controls/validation.md)与章节播放共用时间滑条。波形图标在试听按钮内，播放时原位切为暂停。采用操作与时间滑条分行，短录音保留小数计时。宿主校验音频并缓存摘要，音频仍通过受控本地协议播放。章节播放会话独立于浏览章，切章或切换页面继续播放；桌面底部控制条标明播放工程与章节并可返回当前片段。合成路由、浏览器真实 PCM 和 macOS 隔离实例跨章播放检查通过；人工听感与其他平台待验。

2026-12-15，分析结果、播放栏和本书音频设置共用单章开听动作。未指定朗读方式或旁白且没有录音时，分析后底栏提供「自动配音并播放」。受理多角色收听后才保存本书模式。选择试听候选时仍由用户决定是否批准。[收听与制作分工](docs/knowledge/decisions/chapter-listening.md)

2026-12-08：服务连接的删除改为弹窗确认，完成后回到连接列表并由窗口顶部的短暂提示写明已删除的连接。删除小说改用同一套确认；删除小说、库内音色、音色候选与清理旧密钥在对象离开当前视图后同样由顶部提示回执，触发控件随之消失时焦点落到相邻控件。其余就地反馈不变。[删除确认与短暂提示设计](openspec/changes/confirm-connection-deletion-with-dialog/design.md)

2026-11-30：工程助手的消息流只显示当前会话内容。章节音频的生成进度和跨章查看入口位于播放栏，既有音频在所属章节播放，早期版本通过版本历史查看。定位与刷新失败在操作区域提供只读重试。[反馈与生成状态归属](openspec/changes/archive/2026-12-07-scope-workspace-feedback/design.md)

播放栏左侧显示目标章名、当前阶段与时间，中间保留播放和切章，右侧提供制作操作、播放列表和本书音频设置。首段就绪后即可听，生成进度收在播放列表。暂停时仍更新可播时长。多角色的「生成前检查」用于精修，自动配音能处理的事项不再占用底栏。[播放栏分区](docs/knowledge/decisions/playback-bar-zones.md)

已实现（2026-11-17）：[redesign-agent-workspace](openspec/changes/archive/2026-11-19-redesign-agent-workspace/proposal.md) 已将两个现有助手入口切到共享任务流、整组回答与单一主要输入模式，停止/重试归根任务、结果状态按领域查询；旧逐题表单和重复操作已移除。整章目标推进、通用领域决定与对话内发起生成由 assistant-guided-production 跟踪。选角试听审批和确认采用已接入，macOS 隔离工程通过审批重启、部分批准、目录与设计试听及确认绑定实测。专项故障回归见[选角试听验收记录](openspec/changes/archive/2026-11-19-add-casting-preview-approval/validation.md)。中英亮暗/小窗口自动化与 macOS 隔离公开工程的真实模型、停止、重开回答和审阅往返已验；其他平台、屏幕阅读器和真实 IME 候选窗仍未验，见[验证记录](openspec/changes/archive/2026-11-19-redesign-agent-workspace/validation.md)。

## 开发

首次创建应用状态时默认开启匿名使用分析和自动错误报告。配置了 PostHog 的发行构建可上报，开发调试窗口和测试夹具跳过采集。使用分析包括系统版本、整机和 CPU/推理加速器型号、内存分档、制作与收听里程碑。详见[事件口径与验收](openspec/changes/measure-listening-activation/validation.md)。可在初始化向导或「设置 → 通用」分别关闭。启动前设置 `CASTGLEAN_TELEMETRY_DISABLED=1` 可禁用全部上报。已有偏好保持不变。

配置了美国区 PostHog 的桌面发行版可通过最左侧栏设置上方的[意见反馈](openspec/changes/add-in-app-feedback/design.md)联系开发团队，查看未读回复和继续追问。首次发送后，本机保存独立匿名会话，关闭两项自动统计不影响收发。断开本机后无法找回历史。请勿填写正文、密钥或个人信息。全局禁用上报时不启用客服通信，公开讨论可使用「设置 → 关于 → GitHub Issues」。

[运营配置与验收](openspec/changes/operate-desktop-posthog/validation.md)包含稳定性告警、周报、发布标注、分群和[客服分诊](docs/support-triage.md)。启用匿名使用分析的美国区桌面发行构建可在启动时检查是否暂停新的自动预生成。离线时沿用本书设置，手动制作、播放和已有队列不受开关影响。

```bash
pnpm install        # 安装前端依赖
pnpm tauri dev      # 常规桌面窗口
pnpm desktop:dev    # 加载专用开发配置，启用仅本机的 MCP 调试桥
pnpm build          # 前端类型检查与构建
cd src-tauri && cargo check   # 校验 Rust 宿主
```

Windows 安装器包含 CPU 桌面宿主和独立 CUDA worker。开发时用 `cargo build --manifest-path src-tauri/Cargo.toml --locked --release --target x86_64-pc-windows-msvc --features cuda-worker --bin castglean-cuda-worker` 单独构建 worker。构建机使用固定的 NVIDIA CUDA Toolkit 13.0.2、兼容 MSVC、`CUDA_COMPUTE_CAP=120` 和 `NVCC_APPEND_FLAGS=-Xcompiler=/MD`。用户在模型中心按需准备运行库。推送版本标签后，CI 自动签名构建、校验并发布桌面包。[发行操作](openspec/changes/release-desktop-app/operations.md)

## 界面预览

模型中心、音色中心与书架首次读取时在各自结果区显示对应的表格或卡片骨架。无数据、无匹配和首次读取失败在结果区居中。朗读顺序、音色候选、文本模型连接与选择、全局搜索和播放列表也按各自布局显示状态。

开发服务器提供以下可交互的前端设计预览，设计稿见 [docs/design.figcraft](docs/design.figcraft)：

集合页（模型、音色）的空态、搜索无结果态与加载态锚定在搜索与筛选控件正下方，同类状态形态一致；未知地址等路由级状态保留应用级导航栏。
两级侧栏用线框和实心图标区分未选中项与当前页，顶部房屋图标返回工程首页。侧栏外的视图、评价、助手页签和追问按钮保持线框，用底色或下划线标记选中项。[图标导航](docs/knowledge/decisions/icon-navigation-rails.md)

- `/` 打开书架。桌面初始设置依次展示环境与镜像、本地模型、在线 LLM、开始使用。语音合成、情绪分类、语音转写、声线分析和音色设计在同一步按需准备。五类资源共用下载计划、暂停与恢复。完全共享权重的合成和设计入口同步显示同一任务。可跳过全部设置，在书架导入小说或拖入 TXT。已有书籍时可搜索、打开书籍、继续导入草案，或从上次收听的章节续听。导入操作统一进入 `/import`。音色中心和模型中心在侧栏。
- `/import`：独立导入页。没有待确认文件时是整块可点的拖放区（「选择 TXT 文件」，或把 TXT 拖到窗口任意位置），有文件后收为一行「拖放或选择更多 TXT 文件」；每个文件一行，显示文件名、大小、状态、编码下拉、移除与首中尾编码预览，失败原因只在所属文件下方出现。「TXT 导入方式」始终可见并说明文件与书籍的对应方式，向已有书籍追加时显示目标书名。页头常驻「导入 N 个文件」，列表再长也不必滚到底部才能提交；进行中转圈并阻止路由离开。窗口后退回到进入前的页面并归还焦点，导入成功或「返回章节」打开目标书籍并替换导入页记录，取消文件选择停留在导入页。
- 正文顶栏章节标题菜单的「小说格式」提供自动分章、每文件一章和分别成书。「导入小说」按所选方式新建书籍，「追加原文文件」向当前书添加章节；两个入口都只进入导入页。导入页支持调整 TXT 编码，批量导入中断后可从原入口继续。书架与章节标题菜单均可确认删除指定小说，保留原始 TXT 和已导出的文件。
- `/project/sample`：复用真实章节工作台的只读示例，可浏览两章；分析、角色编辑、声音与导出需使用真实工程。
- `/project/:id`：单一章节工作台，左侧是与应用级一致的纯图标工程侧栏、虚拟目录/正文、分章结构编辑与归属检查共用布局。工程角色入口为角色中心页面（非弹窗，master-detail）：左列旁白/角色列表（保留 AI 来源）（绑定状态摘要与搜索），右列所选目标详情集中承载角色身份操作（重命名/别名/复用）、声音绑定（旁白与角色到库音色或预置音色，试听走真实音频链路）、声音画像（人工编辑不被建议覆盖）、选角建议按目标对照（当前绑定与建议并排，逐项采用；显式忽略待补）与音色设计（可预填画像，候选在本目标详情内预选绑定回填）；表单与统计就近渲染，不再有页面级游离表单。工程助手在章节工作台和角色中心均提供「推荐绑定音色」和「AI 设计音色」，为本工程未绑定的目标分别请求目录候选或新音色草稿；也可输入自定义要求，要求随触发消息冻结并交给当前运行的选角阶段，结果卡「审阅选角建议」直达首个待审目标。只有一个工程 AI 助手；检查分章、分析本章、选角和自然语言工具请求共用会话、模型、用量及草稿，切章不换会话。每次运行固定目标，迟到结果可定位回原章；会话历史只显示工程助手会话。结构候选和归属重分析继续显式审阅，角色与人工保护、采用/撤回保持；底部「生成本章音频」可对已分析、已绑定声音的章节发起整章生成，正文默认隐藏行号，紧凑模式隐藏空白行。默认用角色底色标记有效归属，可关闭「显示角色标记」，悬停浮条与角色中心显示对应色点，正文显示菜单可调整紧凑模式、行号和角色标记。片段试听和修改从浮条进入。选区可引用或按起始行分章，也可右键原文行或通过键盘打开分章和合并入口；底栏按当前章状态提供制作主操作。阻塞时从「生成前检查」居中弹窗定位原文、修正归属或就地补音色；本书音频设置在右栏打开，关闭后恢复原先的 AI 助手或片段属性与草稿。底部制作区承载真实单元进度、片段试听与停顿编辑，macOS 单章样本已验。范围及本轮验证见[融合验收](docs/desktop-studio/project-assistant-validation.md)，此前归属原生公开样本见[归属验证](docs/desktop-studio/chapter-analysis-validation.md)。
- `/models`：独立模型中心，展示当前构建实际编译的本地模型与离线盘点状态（未下载/部分就绪/已就绪/下载中/失败），支持准备计划确认、分阶段进度、取消/重试及加载验证；各模型通过固定清单直接盘点和读取共享 Hugging Face 缓存。模型详情支持[单模型删除和残留清理](openspec/changes/add-model-removal/design.md)，须确认外部程序可能共用缓存。语音合成、音色设计、分析模型三个分类与音色中心共用一套资源列表：页头下依次为工具栏、列表区与底栏，前两段固定、仅列表区内部滚动；表格与卡片视图用分段图标按钮单击切换，底栏为条数、每页行数与数字页码；首次读取较慢时显示本机模型检查阶段，有数量时显示已检查数与总数。表格状态列用进度环，卡片与详情用进度条，点击整行打开详情。
- `/voices`：我的音色从 Rust 宿主读取真实资产，支持一次选择多个 `.voice` 包、完整校验、逐项选择与冲突决定、批量导入，以及多个音色导出到一个包；进度和结果可在切页后从任务快照恢复。音色存于应用数据目录 `voices-v3/`，不依赖模型下载或服务连接。预置音色来自实际模型目录，不可作为参考资产导出；真实资产已接重命名、确认删除、原始参考与指定模型试听；播放、推理及传输占用时删除返回忙状态。预置音色与我的音色默认以卡片浏览，在本次会话中共用视图选择。可按名称、模型或音色 ID 搜索预置音色，选中卡片后在侧栏配置试听。切换到表格后，表格视图在描边容器内滚动、整行可点，表头粘附并为滚动留出余量，列表区保留最小高度，同页任务结果面板不会把首行挤到表头之下；每页行数可选，筛选变化自动回到第一页，翻页后滚回顶部；只有一页时底栏只显示条数。首次读取显示表格或卡片骨架，有结果时刷新保留列表，空状态在结果区居中。
- 音色详情以真实绑定数据展示工程引用（工程名与旁白/角色目标，可定位到对应工程的角色中心），无引用时如实显示为空。入库要求描述：设计路径自动带出、导入无描述项须逐项补填否则不发布；描述可修改，身份与引用它的绑定不变。删除被工程引用的音色会被拒绝并列出引用清单。
- `/voices/new`：文字设计与参考录音两种创建方式分别使用真实设计引擎和用户 WAV。点击声音特征可追加到描述末尾，仍可直接编辑。宽窗口并排展示草稿和候选，窄窗口按顺序排列。参考录音与准确转写可在不加载模型时保存。支持会话草稿、旧候选保留及常驻试听播放器；现已接入真实设计引擎、WAV 候选、试听和确认入库（描述必填）；候选切页保留，未保存候选不承诺跨重启恢复。
- `/settings`：由最左侧栏底部齿轮进入，双栏布局——左侧可搜索、可调整宽度的分类导航（通用、服务连接、存储位置、语言、快捷键、关于），右侧用同一个居中的限宽栏对齐标题与正文，通用与语言用紧凑的偏好设置行，存储按目录和下载源分组，快捷键按列表扫读，关于页自上而下排列应用资料、维护操作和品牌介绍。服务连接提供文本模型的真实地址和凭据配置，远程语音服务尚未接入，模型资源在模型中心管理。`/settings?section=storage` 可直达分区，未知分区回落到“通用”；切换分区替换当前历史，与当前分区标题对齐。齿轮恢复本次窗口会话最近访问的分区。「退出设置」回到原页面和入口控件，直达且无前一页时回到工程首页。服务连接的上一级动作统一放在内容标题左侧。设置面板在当前会话内常驻，保留未提交草稿、凭据输入和待确认保存。
- 应用界面使用 shadcn Base Nova + Neutral；助手样式取自 assistant-ui Base UI registry。弹窗与详情栏共用紧凑标题行。助手将结果、追问和确认操作放在原会话，按需展开过程。见[视觉基线](docs/knowledge/decisions/default-ui-baseline.md)与[桌面交互验收](openspec/changes/streamline-desktop-listening/validation.md)。

工程下拉位于工程内的左侧目录上方（书架不显示，回到工程走书籍卡片）；模型状态只报告本机真实资源盘点，不隐含文本模型的默认选择。真实工程在统一外壳内采用可收放的目录、章内原文和工程助手三栏。目录行提供章节编辑菜单，搜索可查找本地工程或跳到当前工程的章节，待检查项在独立弹窗中定位。右侧助手与检查器可拖动调宽，助手输入框按 Enter 发送、Shift + Enter 换行，模型与思考强度同排。角色由稳定入口管理；真实工程已支持声音绑定，章节音频第一阶段已实现但原生窗口验收未完成；独立示例不作为真实制作结果。关闭标签只收起视图，标签和阅读位置是界面会话状态；工程、分析、角色、人工修正与 AI 历史由宿主持久化，重开可恢复。

示例页面使用隔离的只读数据，不写入真实工程。整书导入与辅助分章已完成本机验收：桌面宿主冻结 TXT 来源、确认 UTF-8/GB18030/GBK 编码、本地 regex 检测并支持人工标题/起点/分卷调整；不依赖 LLM 或 TTS 准备。浏览器仅提供示例预览；真实工程的打开、校验、读取和保存均由桌面宿主处理。旧版 v1 不再支持，原文件保持不变。

「服务连接」的添加页用品牌标签展示常用供应商、Coding Plan、本机 Magpie 和自定义入口。选择标签后在同页配置，切换时保留各自草稿。已保存的连接用卡片展示名称、协议或默认模型及模型数量，随设置右栏宽度并排或堆叠。详情提供默认模型、编辑、单按钮诊断和经弹窗确认的删除，按连接、工具调用、结构化输出依次展示结果。多连接、多模型与系统凭据继续由桌面宿主管理。 新连接默认用草稿获取并加入厂商返回的模型；可按名称或 ID 跨筛选多选、刷新和调整模型，保存后生效。已保存模型可搜索，展开单行可查看诊断、设为默认或直达参数编辑。部分服务返回的容量显示在选择器中，输出能力上限仅供参考。 OpenAI 兼容网关返回的可编码思考档位随模型记录，重新获取会更新已有模型；ultra 暂不支持。分章诊断通过工程助手调用规则试算和候选提交，正式采用须点击确认。宿主测试、bindings、前端构建、真实桌面主链、故障恢复及 128 MiB／10000 章容量往返已通过；指定 Magpie 网关的 OpenAI、Anthropic、Gemini 三协议均完成列表、文本、工具、Schema 与流式验证。**其他平台、原生厂商端点和发布包性能仍需分别验收，尚未发布**，见[分章验证记录](docs/desktop-studio/chapter-splitting-validation.md)。

本地工程在 SQLite 中保存目录与编辑状态，原始字节和精确 UTF-8 正文单独按摘要保存。提交成功后自动保存，工程通过本地 id 打开；不读取或迁移旧 `.castglean` 文件及恢复目录。来源范围与限额见[数据格式](docs/data-format.md#本地工程与来源)。音色设计、原始参考与模型试听已接宿主，独立验收边界见音色验证记录。章节音频第一阶段（整章生成与播放）已在 macOS 单章样本实测；远程语音服务和系统通知仍待接入。修改归属或音色后的局部重做、重录与版本采用见[单章收尾变更](openspec/changes/add-chapter-audio-redo-and-adoption/tasks.md)。底部轨道、归属范围及停顿导出进展见 [章节音频工作台](openspec/changes/chapter-audio-workbench/tasks.md)。

选中正文后可从浮条将「AI 建议归属」的引用和提示词放入工程助手。发送后只分析该选区和附近原文，核对建议并保存后才修改选区归属。整章分析默认执行只读 AI 预审。[选区归属规格](openspec/changes/archive/2026-12-07-add-selection-attribution-suggestion/specs/chapter-attribution-analysis/spec.md)

## 文档

| 文档 | 内容 |
| --- | --- |
| [docs/desktop-studio/README.md](docs/desktop-studio/README.md) | 桌面有声书工作台企划 |
| [docs/desktop-studio/execution-and-roadmap.md](docs/desktop-studio/execution-and-roadmap.md) | 执行与路线图 |
| [docs/data-format.md](docs/data-format.md) | 数据格式约定 |
| [docs/knowledge/README.md](docs/knowledge/README.md) | 阶段规划、技术决策和可复用的踩坑记录 |
| [docs/brand.md](docs/brand.md) | 品牌规范 |

现行架构与功能契约以工程约定和 OpenSpec 主规格为准。架构诊断重构的逐项处置及复测结果见 [Archify 验收记录](openspec/changes/archive/2026-11-26-resolve-architecture-findings/validation.md)。

前端逻辑测试使用 Vitest，浏览器测试使用 Playwright Test 并按功能分组。执行方式与原生验收边界见[工程文档](docs/engineering.md)。

## 路线图

- [x] [工程助手模型记忆](openspec/changes/remember-assistant-model-choice/design.md)。首次只配置一个文本模型时自动设为默认。工程会记住最后打开的会话，以及发送前选定的模型和思考强度。

- [x] [VoxCPM 角色音色与推荐顺序](openspec/changes/prefer-expressive-role-voices/validation.md)。自动配音、选角候选与手选目录共享宿主顺序。中文 Metal 组合优先考虑可表达语气的声音，CPU 可以手动置顶。

- [x] 资源列表统一（`unify-resource-lists`）：音色中心与模型中心的资源列表共用工具栏、列表区、底栏，只有列表区内部滚动；表格与卡片视图用分段图标按钮单击切换；底栏为条数、每页行数与贴齐右缘的数字页码（首页与末页始终可见），只有一页时只显示条数。资源状态按是否需要关注分级，表格状态列用进度环，卡片与详情用进度条；顺带修正表头勾选只选中本页最后一行、长列表把底栏顶出窗口。单测、Chromium 定向回归与无头 WebKit 的中英亮暗、1024×680 与 520 宽截图核对通过；macOS 原生窗口并入统一原生验收，见[决定记录](docs/knowledge/decisions/resource-list-layout.md)。

- [x] 朗读模型的自动选择顺序与推荐呈现（`personalize-tts-routing` 第 6 组）：设置新增「朗读」分区，显示默认旁白与按书籍语言查看的自动选择顺序，可拖动手柄或用行菜单上移、下移、置顶，随时恢复自动顺序；手动顺序保存在本机偏好，默认旁白、未绑定角色与首次准备推荐共用。模型中心去掉页顶推荐面板，推荐先准备的模型在列表行内标记并写明依据；盲听投票、赞踩与重录评价按动作分组。宿主单测、Chromium 与无头 WebKit 回归通过；macOS 真实窗口并入统一原生验收，见[任务](openspec/changes/personalize-tts-routing/tasks.md)与[决定记录](docs/knowledge/decisions/speech-model-order.md)。

- [x] 导入小说由弹窗改为独立页面（`import-novel-as-page`）：所有入口只进入 `/import`，页内选择或拖放 TXT；拖放区两态、逐文件行、页头常驻「导入 N 个文件」与进行中阻止离开；书架导入入口移到页头右侧，书架不再显示已打开的工程切换。浏览器目验（中英、亮暗、1024×680）与合成宿主 e2e 通过；真实文件选择器、原生拖放与焦点归还留待统一原生验收，见[任务](openspec/changes/import-novel-as-page/tasks.md)与[决定记录](docs/knowledge/decisions/import-as-page.md)。

- [x] 工程助手活动时间线。宿主持久化有序转录，实时与恢复共用快照。侧栏已接入活动组、子任务就地操作、会话搜索与章节空态。浏览器通过 380×600 回归，macOS 最小窗口通过中英亮暗的隔离工程验收。[任务与验证记录](openspec/changes/archive/2026-12-03-refactor-assistant-activity-timeline/tasks.md)

2026-11-07 本地 AI 任务运行时重构：数据库工程、不可变来源、通用会话、Apalis 调度和 graph-flow 检查点已接入；当时主界面使用新 IPC 与 AI SDK 共享 transport（2026-11-17 已由 AG-UI 替代）。旧 Recovery、便携工程打开/保存和分章专用诊断协议已移除，既有用户文件不扫描、不导入、不删除。Windows 真实桌面已验证导入、后台执行、历史恢复、候选采用、明确重试、正常重启、长历史分页、双会话及最小窗口的中英文亮暗主题；协议使用本机可控夹具，不代表真实模型质量或其他平台验收。完整检查通过：184 项宿主库测试、2 项集成测试、12 项 AI 测试和 9 项播放测试；6 项外部条件测试按原配置忽略。进度见[任务清单](openspec/specs/background-ai-execution/spec.md)，证据见[存储重构验证记录](docs/knowledge/lessons/local-storage-windows-validation.md)。

- [x] 仓库在 Tauri 2 脚手架上重启，品牌与文档迁移完成
- [x] 引擎接入层（B1）：TaleChime path 依赖、hf-hub 共享缓存下载、模型中心真实化
- [x] 整书 TXT 导入、人工分章与可选 LLM 诊断（本机验收；章节归属由下项独立交付）
- [x] 章节角色与归属分析：首次初稿、旁白/台词/内心独白、原文证据、稳定角色与人工保护、重分析候选/采用/撤回；210 项 Rust 测试、浏览器及真实 macOS/GLM 公开样本闭环通过，语义错误和平台边界见[验收](docs/desktop-studio/chapter-analysis-validation.md)。
- [x] 全站视觉体系重设计（`redesign-visual-system`：统一 token/排版/状态语言/空状态，移除开发预览页；浏览器截图亮暗×中英验收、biome/tsc/22 项 node 测试与桌面构建启动通过）。其视觉规范已被 2026-11-18 的官方视觉基线取代，未执行的桌面核验不再适用，变更按已替代归档，见[替代说明](openspec/changes/archive/2026-11-23-redesign-visual-system/tasks.md)
- [x] 统一表单接线与交互一致性（`unify-forms-theme-and-interactions`）：表单按显式提交、即时编辑、消息三种方式接线，共享 Combobox 与 Number Field 封装，导入、结构、归属、绑定、音色与设置表单迁移，跨章播放会话与唯一控制条，读取重试与任务重试区分，样式边界检查（Biome 两条 Tailwind 规则与 `scripts/check-visual-boundaries.mjs`）。自动化证据见该变更的 validation.md；其静阅青视觉部分已被官方视觉基线取代，2026-11-23 对账后仍开放 `manual-attribution-dialog` 统一接线与真实窗口、读屏、系统输入法验收
- [x] 分章工作台前端重写：目录/原文/助手联动、结构差异、整套方案审阅、历史与输入体验；17 项 AI/分章测试、9 项播放测试及浏览器隔离 IPC 亮暗×中英回归通过，真实 macOS 构建启动通过，原生桌面交互未验证，见[验证记录](docs/knowledge/lessons/chapter-splitting-workbench.md)。
- [x] 全应用界面一致性：统一 10/8/12/16px 控件/列表/面板/弹窗圆角，清除式搜索、音色创建高级选项和设置减负；128 组小窗口中英亮暗/浏览器与合成桌面检查通过，真实原生交互另行验收，见[实现与验证](docs/knowledge/decisions/desktop-interface-consistency.md)。
- [x] 桌面流程与布局减负：上下文栏替代标题说明式页头，分类/操作集中、模型整行入口、连续创建/选择 TXT、紧凑音色表单与候选分区；浏览器回归通过，原生桌面另行验收，见[调研与验证](docs/knowledge/decisions/desktop-workflow-layout.md)。
- [x] 会话模型与上下文：移除正常对话固定输入/输出/累计配额，展示服务商最新请求用量、可选模型窗口及输出参数，支持直接切换下次模型；190 项宿主测试及前端回归通过，见[决定与验证](docs/knowledge/decisions/ai-conversation-controls.md)。
- [x] 统一章节工作台与工程外壳：分章/归属模式、真实角色入口、阅读锚点及草稿保持，浏览器与自动化验证见[交付记录](docs/knowledge/decisions/unified-chapter-workspace.md)；本轮原生桌面未重新验收。
- [x] 声音绑定与 AI 选角建议：角色中心页面、旁白/角色到库与预置音色的显式绑定（期望修订+幂等回执+审计）、声音画像建议层、选角建议专业任务（运行内选角阶段与原子提交工具）、页内设计入库回填、音色描述必填与可维护、跨工程反向引用与删除保护；schema v4、313 项宿主测试、前端构建/Lingui/Biome 通过，见变更 `bind-character-voices`（已归档，桌面人工验收由下方重构条目承接）。
- [x] 角色中心 master-detail 重构与选角会话集成：左列目标列表（绑定摘要与搜索）+ 右列目标详情（身份/绑定/画像/建议对照/设计），目标级表单就近渲染；AI 选角入口统一到工程会话（角色中心的快捷入口与自然语言请求共用选角领域能力），结果卡「审阅选角建议」直达首个待审目标，设计候选预选发起目标；316 项宿主测试、前端构建/Lingui/Biome 通过，macOS 原生与真实模型主链已验，撤回采用/显式忽略仍待补，见[验收](docs/desktop-studio/voice-binding-acceptance-2026-11-10.md)及变更 `restructure-character-center`。
- [x] 多角色听书按配音性别和听感年龄自动选角。角色中心的「听感年龄」可覆盖分析值，也可选「跟随分析」。原文明示十八岁时优先青年声，沉稳等表演要求单独匹配。已采用的录音不会自动重录。[验证和升级范围](openspec/changes/improve-age-aware-voice-casting/validation.md)。角色中心显示分析值及人工设置，中文 Kokoro 预置音色按已登记的标签匹配。少年声不足时可选青年声。声龄明确时，独立音色用尽后优先复用合适的角色声。若只剩冲突的旁白，提示补选音色。回听同来源、同模式的完整采用录音时直接播放旧版，新生成或显式重做使用当前绑定。真实模型与原生验收范围见[变更记录](openspec/changes/auto-cast-voices-by-gender/validation.md)。
- [x] AI 组件迁移 shadcn AI Elements 形态（`migrate-ai-elements-shadcn`）：AI SDK Elements 已宣布 2026-11 底弃用；新增 `ui/message`、`ui/bubble`、`ui/message-scroller`（基于 `@shadcn/react`），`ai-elements/message.tsx` 三件套删除、Streamdown 渲染器迁为 `components/markdown.tsx`，会话消息线程换 Message Scroller（跟随流式、前置历史不跳动、回到最新），用量进度换 `ui/progress`；行为契约（转义、工具体隐藏、分页）由既有测试锚定，tsc/87 项测试/边界检查通过。该变更落地的三个消息件已由下条 assistant-ui 重写删除，其真实会话验收未执行、由下条变更承接，本变更按已替代归档（见[替代说明](openspec/changes/archive/2026-11-23-migrate-ai-elements-shadcn/tasks.md)）
- [x] Agent 会话区全面 assistant-ui 化（`rebuild-agent-ui-on-assistant-ui`）：删除自建任务树聚合（`task-index.ts`）与 shadcn AI Elements 消息件（`ui/message`、`ui/bubble`、`ui/message-scroller`），消息流改为 assistant-ui registry 生成件（Base UI flavor，文案 i18n 化）+ 宿主工具卡与消息级结果引用；会话切换内嵌 ThreadList；宿主协议层经审视不改。快捷入口结果与上下文 chip 在消息级渲染，失败工具体隐藏保持。tsc/Biome/build/单测绿，浏览器 fixture e2e（unified-workspace 全链路等）通过；原生窗口验收未执行
- [ ] 首个原型：正文阅读区、检查面板与播放器已在 macOS 单章工作流同屏使用；公开长章的持续后台负载、阅读与播放流畅性待专项验收。[验收范围](docs/desktop-studio/technology-choice.md#首个原型验收)
- [x] 整章顺序生成、真实进度、持久音频与连续播放已实现。2026-11-24 在 macOS Apple Silicon 调试窗口以 Kokoro CPU 跑通单章生成、播放与重启读回。生成中断、资源互斥等较广的原生验收仍由[章节音频任务](openspec/changes/chapter-audio-generation/tasks.md)跟踪。见[单章原生复验](docs/desktop-studio/chapter-audio-validation.md#2026-11-24-局部重做与版本采用的原生复验)。
- [x] Apple Silicon 可在章节音频设置选择 Metal 或 CPU。2026-11-27 的本地安装包在 Apple M4 Pro 上以 Kokoro 验证 Metal 整章生成、播放和 WAV 导出，并在同一章切回 CPU 生成新版本。见[安装包验收](openspec/changes/release-desktop-app/validation.md#2026-11-27-apple-silicon-安装包章节合成)。
- [x] 多角色章节可混用不同模型的预置音色。一个角色跨模型换绑后，局部重做沿用其他配置一致且可读的片段。数据库 v14。[实现与验收](docs/desktop-studio/chapter-audio-validation.md#2026-11-30-同章混用预置音色模型)。
- [x] 同章混用预置模型时，CPU 按需保留至多两个已加载实例。内存余量不足时退回单实例，继续沿正文顺序合成。基准与设备边界见[章内缓存验收](openspec/changes/archive/2026-11-30-cache-chapter-cpu-models/validation.md)。
- [x] 章节音频工作台：可直接用单音色朗读整章，也可直接请求多角色收听，由宿主按需准备角色与音色。播放栏中央可直接开始听、继续、暂停或重试。本书音频设置保存朗读模式及合成设备，旁白音色和克隆模型保存在工程配音中，切章和重启后沿用。合成设备默认自动，结合当前模型、正文语言和本机设备证据选择 CPU、Metal 或已启用的 Windows CUDA。片段轨道默认收起，展开后位于播放控制栏下方。「制作结果」按工程展示最多五条最近任务，活动任务优先。打开记录只切换章节。WAV 导出保留在宿主，页面导出入口待接入。见[章节音频验收](docs/desktop-studio/chapter-audio-validation.md#2026-11-30-章节-wav-原位导出)。
- [x] 全局快捷键统一治理：TanStack Hotkeys 声明式注册（`src/lib/hotkeys.ts` 为唯一键位来源）、弹窗与音频拖拽独占作用域、Cmd+B 双触发消除、输入框焦点与 IME 生命周期防护、显式按键复位；构建与前端回归、macOS 原生面板/弹窗及真实组件合成事件验证见[验收记录](openspec/changes/introduce-hotkeys/validation.md)，系统 IME 物理按键终验另列
- [x] 单章收尾：修改归属或音色后按当前计划重做，只合成输入变化的单元，其余沿用已落盘音频；同输入重录指定单元，结果先待采用；版本可查看、重新采用或放弃，派生版本继承可精确锚定的停顿；WAV 导出只接受当前采用版本。该流程由 v13 引入。宿主测试与浏览器回归通过。macOS 原生已验修正、沿用、同段重录与试听、放弃及采用、重启和 WAV 导出。人工听感、VoiceOver、完整原生中英亮暗矩阵、其他模型与平台仍待验。[详细验收](openspec/changes/add-chapter-audio-redo-and-adoption/validation.md#macos-原生流程验收2026-11-24)
- [x] [桌面稳定版 0.3.0](https://github.com/yexiyue/taletwill/releases/tag/v0.3.0) 已发布，支持多参考音色、统一旁白与更新管理。见[验证记录](https://github.com/yexiyue/taletwill/actions/runs/52097686234)。
- [x] [桌面稳定版 0.2.0](https://github.com/yexiyue/taletwill/releases/tag/v0.2.0) 已公开，包含 Apple Silicon DMG、Windows x64 安装器与两平台的签名更新文件。Windows 默认使用 CPU，符合条件的设备可按需准备 CUDA 运行库。
- [ ] 后续正式版的平台证书签名、Apple 公证、全新环境安装与稳定版跨版本升级待验收。见[发行记录](openspec/changes/release-desktop-app/validation.md)。
- [ ] 「音频制作」页与多章批量生成同批交付，提供选章、批量检查、持久队列和结果管理。[多章音频制作路线](docs/desktop-studio/execution-and-roadmap.md#音频制作页与多章批量生成)
- [ ] 多章制作之后：桌面迷你播放器，支持播放、暂停与切章。[GitHub Issue #4](https://github.com/yexiyue/taletwill/issues/4)
- [x] 助手结果卡就地领域操作（`agent-card-direct-operations`）：统一三段式工具卡（展示行/进度/结果面，结果区折叠态外可见），选角建议卡内逐目标试听与采用绑定/画像（复用角色中心面板）、分章候选卡内整套采用/放弃、归属候选卡内采用/放弃并保留检查器段级修正；全部走既有幂等命令、宿主零改动。浏览器已覆盖归属候选原命令重试、选角进度锚定、选角卡内采用和分章整套采用；桌面真窗口验收待做，见[验证](openspec/changes/agent-card-direct-operations/validation.md)
- [x] [本地段落情绪分类](crates/emotion/README.md)支持 CPU 推理。在「模型中心 → 分析模型」中可按需准备和验证 Liudev RoBERTa，复用原有下载任务与共享缓存。应用不附带权重。
- [x] 新书默认开启「自动朗读风格」，保留已关闭的偏好。多角色章节分析完成后，悬停正文片段或打开片段属性即可查看语气。「设置 → 朗读」默认优先用本地 Liudev，未下载时由归属 LLM 顺带标注，也可选始终使用 LLM 或仅用本地。单音色旁白只用 Liudev，未下载时保持原声。Qwen 1.7B CustomVoice 和 VoxCPM 2B 预置音色可按标注朗读，其他音色正常朗读，片段属性提示能力限制。告诉工程助手或在「朗读语气」中修改，已有完整有效采用录音时自动重录受影响的片段并采用，可撤销。音频区与音轨显示实际录制语气。[实现与验证范围](openspec/changes/apply-local-narration-style/validation.md)
- [ ] 随后：助手驱动制作复用章节和队列宿主能力，补齐跨步骤目标推进；表达质量与演绎另列

详细规划见 [docs/desktop-studio/execution-and-roadmap.md](docs/desktop-studio/execution-and-roadmap.md)。

桌面窗口已接入平台标题栏：macOS 左侧原生交通灯、Windows 右侧自绘窗口按钮，以及未保存会话/活动任务的统一关闭确认。Windows 原生 Snap 适配已接入，实机行为仍待验收；见[标题栏验收记录](docs/desktop-studio/window-header-validation.md)。

模型下载进度使用有序 Tauri Channel 与重连快照，约 100ms 合并最新字节进度，展示实测速率、剩余时间估算与停滞提示；下载默认优先 Xet，不可用时从有效断点回退 HTTP，支持暂停/继续、重启后的手动恢复、范围并发调度与网络读超时；缓存设置与下载确认可在系统文件管理器中打开当前缓存目录。见[验证记录](docs/desktop-studio/model-progress-validation.md)。

模型下载任务、分片策略与验收边界见[下载任务设计](docs/desktop-studio/download-task-design.md)。

音色中心新增七类语音后端与四类设计适配的真实目录，macOS 编译 CPU＋Metal；编译覆盖不等于各模型实测通过。音色包导出在原按钮位置显示进度，成品可在文件夹中定位。候选生成、确认入库、原始参考与模型试听的边界及验收见[音色中心验证](docs/desktop-studio/voice-center-validation.md)。

2026-11-05 原生成品准备工作区验证：三类模型及 Kokoro 两变体的 8 个 CPU/Metal 组合均生成有效 WAV，Kokoro 的桌面确认→准备→就绪→波形试听已验证。人工听感、CosyVoice3 旧数值门禁差异与 `complete-voice-center` 剩余验收仍单独保留，见[验收记录](docs/desktop-studio/voice-center-validation.md)。本轮未发布 SDK/应用版本。

### 中文选角与音色包进度

[官方中文音色 1.0.0](https://huggingface.co/datasets/yexiyue/castglean-voices)含 22 声。打开「音色中心 → 官方音色」，可试听后逐声下载或按筛选结果批量下载。生成自己的文稿还需另行准备兼容的克隆模型。Qwen 1.7B Base 在 Apple Silicon 的 CPU 和 Metal 上覆盖全部 22 声，VoxCPM2 2B Q8 分别覆盖 21 和 20 声。[验证范围与例外](openspec/changes/add-official-voice-packs/first-edition.md)

**官方音色仅限非商业用途。** 允许公开分发、试听、参考克隆与合成，须署名 CastGlean 并标明 AI 合成。禁止冒充他人、诈骗或传播虚假信息。

已取得官方单声文件时，进入「音色中心 → 导入音色包」多选 `.voice` 文件。与本版目录一致的原包可离线安装并用于选角。试听样音和合成模型按需另行下载。

当前只读写[音色库和音色包 v3](docs/data-format.md#音色资产与多音色包-v3)。旧库原样保留，不会自动迁入。旧包需从原始 WAV 与逐字稿重制。已有工程保留原选择和录音，缺少对应资产或指纹变化时需重新确认后才能继续生成。

音色中心、角色音色选择器和选角后端共用[中文预置描述](docs/knowledge/decisions/automatic-voice-casting.md#预置描述与相似候选)。当前覆盖 Kokoro、MOSS Nano、Qwen CustomVoice 和 VoxCPM 四组共 136 个预置，可按描述搜索，无需另下分析模型。同等条件下，成熟低沉与清朗青年男声可以分别匹配不同的预置。音色中心试听、AI 试听提案、双声对照和新角色自动选角共用[克隆模型选择规则](openspec/changes/add-official-voice-packs/routing-validation.md)。在已核对的 Metal 环境下，均衡模式优先尝试满足资源条件的 Qwen 1.7B Base，手选和已确认的组合保留。只选了声音的绑定在制作前需确认模型。

宿主为每个角色向 AI 推荐最多 4 个库音色和 6 个预置音色。同等条件下优先列出不同声线，建议助手给出 3 至 5 个候选供试听，缺声时可以少给。重复导入的同一参考只占一个推荐位，用户指定的副本仍可选。修改名称或说明保留原建议。换掉录音或逐字稿后，受影响的候选需要重新选声，其他候选可以继续采用。工程角色可合并核对建议所需的模型和官方音色，下载与采用分开。个人声音在「我的音色」逐声允许后可参与本次运行的中文自动选角。

Qwen VoiceDesign 与 VoxCPM 的[原创四声试样](openspec/changes/add-official-voice-packs/pilot-screening.md)已在 6 个干净工程用 Qwen 1.7B Base 完成[两章合成和离线复开](docs/desktop-studio/chapter-audio-validation.md)。另在 macOS 原生窗口验证了临时授权到期后沿用原绑定、生成下一章和连续播放。[32 角色匿名候选](openspec/changes/add-official-voice-packs/candidate-round.md)已完成 194 条原创参考和两条克隆路径的 776 对同稿对照。离线盲听包共 1,746 条音频，SenseVoice 辅助回读标出 71 条重点复听。首期由制作人定稿，选入 [22 个非商业参考音色](openspec/changes/add-official-voice-packs/first-edition.md)。仅统计实测组合，未做双人听感打分。[Hugging Face 模型仓库](https://huggingface.co/yexiyue/talechime-resources/tree/main)已按后端与共享组件整理，[独立音色 Dataset](https://huggingface.co/datasets/yexiyue/castglean-voices)已公开音色 1.0.0。[制作与分发](openspec/changes/add-official-voice-packs/production.md) · [本机对照与待听评项](openspec/changes/add-official-voice-packs/benchmark.md) · [后续任务](openspec/changes/add-official-voice-packs/tasks.md)
