# 原生窗口统一验收清单

更新：2026-12-21。状态：待执行。本清单汇总各变更尚未完成的真实窗口验收，不是验收记录。

2026-11-23 决定：真实窗口验收不在各变更里零散执行，留到实现工作收尾后由用户在场统一做一批。2026-12-07 归档 14 个变更时，把它们验证记录里写明的剩余项与 20 个活动变更的未勾任务合并成本清单。

## 使用方式

- 完成一项后在这里勾选，并在对应活动变更的任务上勾选。已归档变更没有任务可勾，在本项后追加日期、平台、模型与设备。
- 表格和文档里只引用文档明确写出的内容。「已有」一栏是已经取得的原生证据，没有写「无」的项不代表失败，只表示没有记录。
- 开始前确认会话未锁屏，见[原生窗口验收需要已解锁的会话](../lessons/native-acceptance-needs-unlocked-session.md)。使用隔离工程与数据目录，正文用公开或自撰文本。
- 除条目另有要求外，每项至少覆盖中文亮色与英文暗色、1440×900 与 1024×680，记录应用版本、平台、模型与设备。

## 1. 导入与书架

- [ ] 首次真实联网下载的准备流程，以及 Windows 和 Linux 的桌面体验。来源：[个人听书验证](../../../openspec/changes/archive/2026-12-07-simplify-personal-listening/validation.md)第 17 行。已有：2026-11-30 macOS 桌面验证拖入 TXT、开听、缓冲接播与重启续听。
- [ ] Windows 和 Linux 上删除小说后的数据清理。来源：同上第 26 行。已有：macOS 隔离实例已验。
- [ ] 官方端点与镜像端点各完成一次真实下载（含进度），中途取消后从部分就绪续齐，重启后状态一致。来源：`talechime-engine-integration` 任务 4.1。已有：无记录。
- [ ] 断网中断后的重试入口、无效凭据的设置引导，已就绪文件不受损。来源：`talechime-engine-integration` 任务 4.2。已有：无记录。
- [ ] 部分导入与导入失败恢复的真实窗口闭环。来源：`unify-forms-theme-and-interactions` 任务 11.2。已有：宿主真实合成链路跑通过一次，部分导入未做。
- [ ] macOS 真实窗口走一遍导入页：从书架页头与章节标题菜单进入 `/import`（不弹文件选择器），系统文件选择器的确认与取消，多文件与编码切换，部分失败后「返回章节」，真实拖放（含非 TXT），窗口后退与焦点归还，批量导入进行中点击侧栏目的地与后退被阻止；中英亮暗与 1024×680。来源：`import-novel-as-page` 任务 6.1。已有：合成宿主 e2e（`e2e/workspace/import-page.spec.mjs`）与浏览器截图。

## 2. 阅读与目录

- [ ] 首次用鼠标选章时的焦点环、方向键续导航与读屏。来源：[目录决策](../decisions/directory-and-inspectors.md)的 2026-12-03 一节。已有：浏览器回归已过，原生窗口和读屏未验。
- [ ] 正式安装包下的正文显示与缩窗播放。来源：[正文显示验证](../../../openspec/changes/archive/2026-12-07-refine-source-reader-display/validation.md)第 15 行。已有：macOS 调试窗口验过 1440 缩到 1024 的播放与隐藏行号后的行操作（2026-11-29），以及空白行紧凑与原样（2026-11-30）。
- [ ] Windows 上的顶栏前进与后退。来源：[导航历史验证](../../../openspec/changes/archive/2026-12-07-desktop-navigation-history/validation.md)。已有：macOS 2026-11-28 已验滚动恢复与无溢出，Windows 未提及。
- [ ] 首次使用引导在真实导入后自动收尾。来源：[首次使用引导](../decisions/first-run-onboarding.md)。已有：未在原生窗口走完。
- [ ] 选区 AI 归属建议的原生桌面与真实模型流程。来源：`add-selection-attribution-suggestion` [任务表](../../../openspec/changes/archive/2026-12-07-add-selection-attribution-suggestion/tasks.md)。已有：无，只有浏览器与协议夹具。
- [ ] 未配置模型时的手工标注、补全、重开、试听与整章多角色生成，以及已配置样本的 AI 乱序发布与后发覆盖提示。来源：`add-manual-speaker-attribution` [任务 3.3](../../../openspec/changes/add-manual-speaker-attribution/tasks.md)。已有：只有浏览器夹具与 Rust 测试，原生窗口、真实模型输出与真实试听都没有记录。

## 3. 归属分析

- [ ] 分析一章后无异常不催确认，生成中点段起播与跟读，失败后保留已完成单元，试听与章节播放互斥。来源：`attribution-review-and-playback` 任务 4.3。已有：无，标注为未执行。
- [ ] 群体默认继承旁白音色的原生试听。来源：[群体台词验证](../../../openspec/changes/archive/2026-12-07-add-group-speaker-attribution/validation.md)第 16 行。已有：显式配置的群体音色在 macOS 上用 Kokoro CPU 验过标注、播放、导出与重启（2026-11-30）。
- [ ] 真实文本模型的群体识别准确率。来源：同上第 31 行。已有：群体识别只用模拟响应验证过。
- [ ] 真实桌面断开服务后的读取重试与任务继续。来源：`unify-forms-theme-and-interactions` 任务 10.1。已有：本机断连有宿主测试，真实桌面未复验。

## 4. 选角与声音

- [x] 章节工作台和工程角色页斜杠菜单的「推荐绑定音色」「AI 设计音色」。2026-12-08 在 macOS 原生窗口用真实模型跑通，并验过推荐音色试听与采用、设计生成与入库绑定，以及重开工程读回绑定。见 [任务 9.3 与 9.4](../../../openspec/changes/restructure-character-center/tasks.md#9-统一工程助手快捷命令2026-12-08)。
- [ ] 工程角色页欢迎区的「推荐绑定音色」「AI 设计音色」。已有：浏览器合成 IPC 验过。来源：[任务 7.2](../../../openspec/changes/restructure-character-center/tasks.md#7-角色绑定状态与助手快捷入口2026-11-30)。
- [ ] 真实选角试听审批与步骤列表。来源：[选角步骤验证](../../../openspec/changes/archive/2026-12-07-show-casting-todo/validation.md)第 8 行。已有：无，写明原生窗口未复跑。
- [ ] 助手界面配合真实模型、试听与合成引擎，以及窗口拖动。来源：[助手层级验证](../../../openspec/changes/archive/2026-12-07-refine-assistant-hierarchy/validation.md)第 10、17、23、29、40、47 行。已有：macOS 开发窗口验过工程加载与右栏切换（2026-11-28）。
- [ ] 结果卡就地操作各跑一轮：批准试听后卡内采用、分章后卡内采用、分析后采用并在检查器精修。来源：`agent-card-direct-operations` 任务 6.3。已有：无。
- [ ] 音色设计到入库、录音到保存与跨模型试听的实际闭环，含中心播放器的定位与音源切换。来源：`complete-voice-center` 任务 6.4、7.2、7.3。已有：任务表未对账，见文末。
- [ ] 七类后端逐个在可用设备上完成一段真实合成，四类设计器各生成一次候选。来源：`complete-voice-center` 任务 7.2。
- [ ] 音色包导入的原生文件选择器与部分结果。来源：`unify-forms-theme-and-interactions` 任务 6.4、6.5。已有：真实宿主只做过试听。
- [ ] 资源读取失败后的重试与长名称键盘检查。来源：`unify-forms-theme-and-interactions` 任务 7.5。已有：有 IPC 级故障注入记录。
- [ ] 服务连接的真实账户与套餐权限，以及原生厂商端点。来源：[模型设置与列表容量](../decisions/model-settings-listing.md)与根 README。已有：无。
- [ ] 听辨中文 Kokoro 的 100 个音色并核对性别前缀和近似音色。相邻两章从播放栏及助手验收匹配、人工绑定、已有录音复用，并用旧工程检查重配后的听感。来源：[自动选角任务 7.3](../../../openspec/changes/auto-cast-voices-by-gender/tasks.md)。已有：见该变更验证记录。
- [ ] 角色中心配音性别行：中英文与亮暗主题下标签、来源说明和下拉对齐，下拉贴右缘，旁白不显示，读屏读出「角色名 的配音性别」。来源：同上任务 6.2，2026-12-07 审查后把这一行收进「音色」分区并改成左右排布。已有：浏览器夹具在 1440、1024 与 680 宽、四种语言与主题组合下截图核对，原生窗口未看。
- [ ] 资源列表统一后的四处列表：模型中心（语音合成模型、音色设计引擎）与音色中心（预置音色、我的音色）的内部滚动与粘性表头，真实下载的状态列进度环与卡片、详情进度条（含暂停和未知总量），整行点击与勾选，数字页码分页与每页行数，表格与卡片视图切换及偏好保留；中英亮暗与 1024×680。两中心另验首次读取骨架、空态居中、目录刷新保留结果和实际读取耗时，并抽查书架、设置与内嵌集合。来源：`unify-resource-lists` 任务 5.1。已有 Chromium 回归与无头 WebKit 截图核对。见[决定记录](../decisions/resource-list-layout.md)。
- [ ] 官方音色的导入收尾与许可说明：真实下载一批后顶部提示出现且页面不留记录、部分失败时保留的一条记录与逐项结果、说明图标的悬停与键盘展开、全部安装后行内不再标注，以及关闭结果后列表不回到读取态；中英亮暗与 1024×680。来源：`add-official-voice-packs` 任务 11.1–11.6。已有：Chromium 回归与四档宽度截图核对，无头 WebKit 截图未做。

## 5. 章节音频

- [ ] 真实窗口里的生成、取消、重启、切章、连播与试听互斥。来源：`chapter-audio-generation` 任务 2.3。已有：2026-11-24 macOS 调试窗口跑通单章生成、播放与重启读回。
- [ ] 从导入未分析正文到逐单元生成、边生成边听、取消或失败后重启与续跑、停顿编辑、导出的完整闭环。来源：`chapter-audio-workbench` 任务 6.1、6.2。
- [ ] 未分析旁白与已分析多角色两条路线，两种产物可独立回放。来源：`refine-chapter-audio-workbench` 任务 3.1。
- [ ] 在 macOS 窄窗口核对常驻与跨页播放栏的三区布局、键盘焦点顺序、弹窗关闭后的焦点归还和首次使用提示锚点。见[播放栏分区任务 4.3](../../../openspec/changes/restructure-playback-bar-zones/tasks.md#4-验证)及[浏览器验证记录](../../../openspec/changes/restructure-playback-bar-zones/validation.md#浏览器检查)。
- [ ] 中英文混排与不同音色的人工听感。来源：`chapter-audio-generation` 任务 2.4。
- [ ] 局部重做与同音色重录的可辨差异和主观听感。来源：`add-chapter-audio-redo-and-adoption` 任务 4.4。已有：macOS 2026-11-24 验过修正、重做、采用、重启与导出的操作。
- [ ] 各语音后端的文本处理矩阵。来源：`backend-owned-speech-text` 任务 2.1。已有：Kokoro CPU 样章已验。
- [ ] 首段声音从扬声器发出的时刻与听感。来源：[个人听书验证](../../../openspec/changes/archive/2026-12-07-simplify-personal-listening/validation.md)第 13 行。已有：计时依据是持久化播放位置。
- [ ] 定位或读取失败的就地反馈、播放失败原位重试，含故障注入。来源：[就地反馈验证](../../../openspec/changes/archive/2026-12-07-scope-workspace-feedback/validation.md)第 7、17、25 行。已有：无，写明未在 macOS 原生窗口复验。
- [ ] 真实模型下的多章连播，以及当前章合成期间预备下一章归属。来源：[Rig 替换任务表](../../../openspec/changes/archive/2026-12-07-replace-assistant-with-rig-ecs/tasks.md)记录段。已有：只有本机协议夹具。
- [ ] 真实服务商下的多章子任务并行运行。来源：[子任务协作任务表](../../../openspec/changes/archive/2026-12-07-expand-rig-subagent-workflows/tasks.md)验证段。已有：只有本机 HTTP 协议夹具。

## 6. 工程助手

- [ ] 发送、工具卡折叠展开、子任务层级、回答表单、会话切换、历史恢复、停止与重试。来源：`rebuild-agent-ui-on-assistant-ui` 任务 9。已有：浏览器全链路已过。
- [ ] 关键任务、中断后继续、切页、重启与取消。来源：`rewrite-agent-ag-ui` 任务 6.3。已有：无。
- [ ] 真实供应商的流式显示与推理摘要返回。来源：[统一会话验证](../../../openspec/changes/archive/2026-12-07-unify-assistant-conversations/validation.md)第 8 行。已有：模型响应与桌面 IPC 用的是夹具。
- [ ] 流式更新、快照与历史重放时消息不重复。来源：`fix-assistant-message-ownership`。已有：该变更没有验证记录文件。
- [ ] Windows 原生窗口下的助手与连播。来源：[Rig 替换任务表](../../../openspec/changes/archive/2026-12-07-replace-assistant-with-rig-ecs/tasks.md)记录段。

## 7. 设置与系统

- [ ] 朗读设置与模型中心的推荐标记：设置「朗读」分区里拖动手柄、行菜单的上移／下移／置顶、键盘路径（空格抓取、方向键移动）与恢复自动顺序；模型中心行内的「推荐先准备」标记与依据、全部被阻碍时的说明行；页头与「本书音频设置」弹层的入口及退出设置后的焦点归还；盲听投票、赞踩与原因下拉、重录待采用的评价。另用真实模型确认手动顺序会改变默认旁白与播放栏「准备旁白」的选择，重启后仍保留。来源：`personalize-tts-routing` 任务 6.6。已有：Chromium 回归与无头 WebKit 的中英亮暗、1024×680 与 720×520 截图核对，原生窗口未看。见[决定记录](../decisions/speech-model-order.md)。
- [ ] 齿轮直达、退出返回、分区深链在亮暗、中英与 1024×680 下的表现。来源：`settings-as-route` 任务 4.2。已有：`unify-settings-navigation` 在浏览器与 macOS 开发窗口复核过分区、添加连接与存储保存栏，可在对账时确认是否已覆盖。
- [ ] 全部快捷键、系统输入法组合、弹窗与拖拽作用域，开发模式下无双重触发。来源：`introduce-hotkeys` 任务 5.1。已有：macOS 原生面板与弹窗验过，系统输入法物理按键未验。
- [ ] 注入前端异常后日志可见，诊断包可打开且清单一致，「生成→失败→检索→导出」闭环。来源：`host-logging-and-diagnostics` 任务 4.2、4.4、4.5、5.4。已有：日志落盘、汇入、崩溃记录与性能事件已实证。
- [ ] 表单接线的原生复验，覆盖关闭、输入法与读屏。来源：`unify-forms-theme-and-interactions` 任务 1.2、2.2、10.6、11.3。
- [ ] 真实工程的全流程审计：入口、状态、键盘、亮暗与小窗口。来源：`redesign-production-experience` 任务 1.1、1.2、1.5、4.1、4.2。
- [ ] Windows 原生 Snap 适配的实机行为。来源：[标题栏验收记录](../../desktop-studio/window-header-validation.md)。
- [ ] macOS 原生窗口核对：连接与小说的删除确认弹窗（含弹窗打开期间全局快捷键暂停）、库内音色删除的系统对话框、顶部短暂提示与交通灯标题栏区域的层叠，以及提示的读屏播报。来源：`confirm-connection-deletion-with-dialog` 任务 4.8。已有：浏览器回归与中英文、亮暗、720–1360 宽的截图；书架删书与移除候选后的焦点落点。

## 8. 安装包与更新

以下来自 `release-desktop-app` 的[对账表](../../../openspec/changes/release-desktop-app/tasks.md)，已有证据见该表。

- [ ] 发布后的匿名复核在下一个候选标签上完整执行。RC 14 因脚本目录重名没有跑完，脚本已修正。来源：任务 2.6。
- [ ] 更新界面的中英文与键盘交互，以及离线失败后重试成功。来源：任务 3.2。
- [ ] 候选包在最低声明系统上干净安装，走完导入样章、生成、连续播放、修改归属、局部重做、采用、重启与导出；记录 Gatekeeper 与 SmartScreen 的实际提示。来源：任务 4.1。
- [ ] 缺 WebView2 的 Windows 安装路径，以及无 NVIDIA 显卡的 Windows 上的 CPU 生成、播放与导出。来源：任务 4.1。
- [ ] Windows 本机 CUDA 版的跨版本升级，含运行库零重下载和升级后的播放与导出。来源：任务 4.2。
- [ ] 断网或中断、篡改签名、生成或导出时延后安装、编辑未保存时取消，以及失败后旧版可用。来源：任务 4.2。
- [ ] 有 NVIDIA 驱动但无 CUDA Toolkit 的干净 Windows 环境：按需准备运行库、CUDA 生成播放与导出、缺驱动反馈。来源：任务 4.3。
- [ ] 签名候选包的装包、应用内更新与运行库复用。来源：任务 6.4。
- [ ] 首个稳定版：两个最终安装包的干净安装、签名校验、首章全流程、卸载不影响工程数据。来源：任务 5.1 至 5.3。

## 实现缺口

以下是尚未写完的功能或测试，不是验收。它们完成后再进入上面的清单。

- 选角建议采用后的显式撤回与显式忽略：`restructure-character-center` 任务 6.1、6.2。
- 手动归属缺的专项测试，以及尚未实现的「从历史选择任意旧版本恢复」：`add-manual-speaker-attribution` 任务 1.1、1.2、1.3、2.2、3.1、3.2，逐条见该任务表的 2026-12-07 对账。
- 日志里的单元处理耗时、整章总耗时、LLM 请求总耗时与重试次数：`host-logging-and-diagnostics` 任务 2.3、2.4、6.3。
- 分析无效阻塞、单元采集上限、引擎加载与命令层并发测试：`chapter-audio-generation` 任务 1.6。
- 输入框撤销与会话草稿恢复的断言、手动归属对话框的统一表单接线：`unify-forms-theme-and-interactions` 任务 8.4、11.1。
- 规范编写与控件审计：`redesign-production-experience` 任务 1.3、1.4、1.6、3.2。
- 发行侧的前置工作：最低系统目标与首发正文的支持系统（`release-desktop-app` 任务 1.1、2.5），稳定版代码签名凭据（1.3），发布脚本的自动化测试（2.4），应用内更新保护的操作说明（3.3）。
- 未对账的任务表：`complete-voice-center`（3.1、6.1、6.4）、`remove-test-legacy`（1.3）、`backend-owned-speech-text`（2.2）、`talechime-engine-integration`（2.5）。这些项可能已实现，需要按证据核对后再决定勾选或列入此处。
