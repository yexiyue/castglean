# AG-UI runtime 的受理与恢复边界

日期：2026-11-17。适用于 `@assistant-ui/react-ag-ui 0.1.10`、`@ag-ui/client/core 1.0.4`、Rust `ag-ui 0.5.0-alpha.3`，macOS arm64 与浏览器夹具。

- `runtime.thread.append` 不等待异步宿主受理。直接 await 它后清空草稿，会在受理失败时丢失输入。`DesktopAgent.submit` 单独等待受理结果；错误带会话归属，迟到失败与请求核对结果不能污染新会话。覆盖见 `ag-ui-agent.test.mjs` 和两项 assistant session-race 浏览器用例。
- 仅用 `MESSAGES_SNAPSHOT` 可以展示内容，但不能保证 runtime 将 interrupt outcome 附到正确的活动回复。实际 producer 同时发标准文本与工具生命周期，再发权威快照；runtime 通过完整重放导入一次历史。早期“先导入历史、用尾消息作 parent”的接线已由下述工具-only 根问题回归替代。切页后的问题必须经 runtime 回答，不能只按数据库 pending 绘制一张无法提交的表单。覆盖见 `ag-ui-interrupt.spec.mjs`，包含新 run、同子任务身份、单次回答与草稿保留。
- 官方 runtime 的 runId 是不透明字符串，本版本使用短 nanoid。宿主不能套用旧请求的 UUID 假设；会话/订阅等应用身份仍按各自契约校验。
- 前端 `rxjs` 精确使用 7.8.1，与 AG-UI client 统一实例；额外安装 7.8.2 会因 Observable 私有成员产生类型不兼容。锁文件和 tsc 验证此边界。

宿主仍负责租约、来源与领域权限；这些接线约束不引入旧协议兼容、通用 schema 验证或库命名修复。验收范围见 [validation](../../../openspec/changes/rewrite-agent-ag-ui/validation.md)。

## 2026-11-17：工具-only 根问题必须重放工具生命周期

适用 `ag-ui = 0.5.0-alpha.3`、`@assistant-ui/react-ag-ui = 0.1.10`。真实模型可能只产生 `request_input` 调用而没有可见文字。只重放 `TEXT_MESSAGE_START/END`、消息快照与 interrupt 终态时，页面可读到持久问题，但官方 runtime 的活动助手回复可能没有工具内容，`submitInterruptResponses` 报无可回答中断。

宿主现在从同一权威页补发 `TOOL_CALL_START/ARGS/END/RESULT`，包括原 parentMessageId 和 subagentRunId；增量只发新增调用/结果，不用临时文字撑开消息，不另写中断 reducer。回答按钮等待官方 `useAgUiInterrupts` 与宿主问题身份一致再启用，输入可先填写。普通快照仍负责最终内容与历史，标准生命周期负责流中的关联。

证据：`src-tauri/src/ai/protocol.rs`、`ai::assistant::tests::context::a_native_request_input_tool_persists_one_gate_and_stops_the_model_loop`；公开隔离宿主的完整帧 `tests/fixtures/ag-ui-root-interrupt.json` 在 `e2e/assistant/agent-workspace.spec.mjs` 走官方 runtime 恢复/回答。多问题的原子消费、跨会话和重复消费由 `ai::protocol::page::tests::necessary_answers_are_atomic_and_cannot_cross_sessions_or_be_consumed_twice` 验证。最终原生复验与 WebView hidden 限制见[工作区验证](../openspec/changes/archive/2026-11-19-redesign-agent-workspace/validation.md)，捕获帧通过不能代替最终原生点击。


真正卸载/重开工程时，先 `thread.reset(fromAgUiMessages(history))` 再跟随同一运行，会把无正文工具回复预先作为已完成历史导入，重放后可能没有可回答 gate。当前只在成功读到宿主页后清空 runtime，再用 `resumeRun({parentId:null})` 跟随标准重放，由官方 runtime 一次导入历史；展示索引继续用宿主消息和官方转换器，不清掉最后内容或重挂载原文。`following` 仅区分只读跟随与当前发送，不把 SDK 重放的 isRunning 当作模型正在执行。恢复失败保留快照和阅读位置，只给重新读取。

回归必须真正卸载工程再打开，不能只切隐藏面板。`the captured native tool-only replay accepts an official answer` 使用工程首页往返复现，保留回答草稿且只产生初次请求和回答请求；`failed history resync keeps the last task and only reads again` 验证读失败不清空、不重跑。`DesktopAgent.submit` 还必须处理官方回答入口的异步校验拒绝，否则等待受理的 Promise 会悬挂。


## 2026-11-17：窗口滑动与受理后停止失败

审查复现两个客户端边界，适用版本同上：宿主有界历史窗口向前滑动时，最新页之外的消息仍属于已经加载的历史，不能只保留手工前置分页的缓存。`DesktopAgent` 通过 `AgentHistory` 按消息/记录/运行/子任务身份累积合并，以新页覆盖可变事实；连续窗口保留最早 `before`，不以新窗口替换用户已加载的解释或结果。完全断档的重连窗口会重新开放补读游标，按该游标对应的消息/记录锚点插入缺页；不能仅传播旧 `before=null`，也不能把中间缺页放到最早历史之前。补读期间若出现更晚断档，先保留较新的游标和锚点，再继续只读补齐。测试先加载 1–40，再接收 22–41 和 23–42，验证历史连续、结果不丢且状态更新不重复。

`agent_start` 的成功受理与随后的 `agent_cancel` 失败也必须分开。停止失败不能拒绝已经成功的发送、清掉受理身份或跳过订阅；当前先完成受理并跟随，再将停止失败报告给原会话。新回归覆盖延迟受理期间停止、cancel 失败、仍可接收最终成功，并断言只调用一次 start/cancel。具体审查与候选采用状态修复见[审查记录](../openspec/changes/archive/2026-11-19-redesign-agent-workspace/review.md)。


## 2026-11-17：续跑、回答恢复与会话导航审查

- 专业任务开始后，输入栏会把停止权交给根任务；根任务流必须同时提供停止入口，否则分章、分析与选角运行时整页没有停止操作。`AgentWorkspace` 统一调用根 run 的 `stop`，取消中禁用，不重复派发。
- 官方回答 API 在宿主受理前清除 runtime 的中断状态。核对原请求确认为未受理后，即使用户放弃恢复，也要只读刷新权威历史并重放问题；不能只保留数据库问题卡而让提交按钮永远等待 runtime。回答草稿继续按会话/问题身份保留。
- 新建的未持久化空会话不计入官方已保存会话数；唯一已保存会话仍须可见，不能只根据列表数量隐藏切换器。
- 同轮同名委派必须按当前 producer 的未认领工具事实关联，排除失败与已关联调用；正常的 `status=accepted` 工具结果仍可启动子任务。串行和并发回归防止全部归到第一个调用。
- 续跑会把 invocation 的 run 归属转到新运行，但旧消息仍引用原运行。历史分页同时按消息携带的 producer 身份读取归因，不能只按该页 run ID 查询。回归在续跑后追加另一运行，再读旧页核对工具与子任务归属。

回归入口：`e2e/assistant/session-recovery-regressions.spec.mjs`、`src-tauri/src/ai/protocol.rs`。这些是合成协议/浏览器与宿主回归，不替代原生窗口或真实模型验收。

## 2026-11-26：快捷任务的消息身份（历史实现，2026-11-30 已替代）

从「检查分章」快捷入口启动的任务没有父工具。macOS 本地会话只读核验显示，截图中的开场白在 SQLite 只出现一次。适用 `@assistant-ui/react-ag-ui 0.1.10`。运行时把无父工具的子代理流提升到主消息，又按持久消息 ID 导入快照。在回复从空变为有内容并继续收到工具事件时，两份投影会同时出现。

宿主为可沿父工具链归属的委派保留子代理作用域，其余流式事件使用主消息作用域。先发持久消息的开始事件，再发同一消息的思考、正文和工具。快照与状态事件继续携带持久任务身份。现有历史可按原有消息身份重放，无需迁移或重新执行。

[宿主回归](../../../src-tauri/src/ai/protocol.rs)覆盖分章、归属分析、选角的快捷与委派身份，以及无父工具的预审。[浏览器回归](../../../e2e/assistant/session-messages.spec.mjs)用旧事件作用域复现两次渲染，检查修复后的实时更新、结果卡和重新进入工程。真实模型与发布包未在本次复测。

## 2026-11-28：重试时清除上一次执行的提示

工程助手在 `@assistant-ui/react-ag-ui 0.1.10` 下显式重试时，需要像普通发送一样清除前端执行失败状态。旧结果保留，新尝试的受理失败和运行失败各自进入会话错误处理。重放已有失败历史时，runtime 已通过 `onError` 上报，调用方也要处理 `resumeRun` 返回的拒绝。

[浏览器回归](../../../e2e/assistant/session-recovery-regressions.spec.mjs)通过失败快照、再次失败和最终成功验证提示切换及重试关联。验证使用模拟宿主，未复测原生窗口与真实模型。

## 2026-11-30 单一运行跨过模型与宿主阶段

macOS 桌面验证中，工程助手受理朗读后先关闭回复，随后的归属阶段追加结果时出现存储失败。模型回合结束和整个朗读运行结束发生在不同时间。宿主持有消息至运行终态，已发布的工具、结果和分析窗口仍可随时订阅或重放。

首轮连续配音暴露了另一处错误。单次绑定命令返回绑定行修订号，将它用于下一角色的工程修订校验会在旁白之后冲突。自动绑定现在在同一个工程锁和事务中验证整批修改，各目标使用自身修订号。目录选择不足时整批回滚。

同一对话内重复收听时，模型可能根据上轮结果回答“已提交”，没有产生新的播放操作。当时宿主按完整收听指令匹配文本。每次播放都依赖本次请求和真实可读媒体。[当时的规格与实机证据](../../../openspec/changes/archive/2026-11-30-assistant-guided-production/validation.md)

2026-12-12 更新。文本匹配和下文的 `ListenRange` 已移除。自由输入由工程助手解释，单章和多章收听统一使用本次受理的批次引用。当前执行与恢复边界见[工程助手与章节任务](../decisions/assistant-chapter-jobs.md)。

### 2026-11-30 连播受理后的消息收尾

`WorkspaceAction::ListenRange { count }` 在 JSON 中带参数。按字符串识别领域任务会漏掉它，导致模型工具返回后助手消息提前关闭，后台已开始制作，回复却写不进批次引用。运行现在按类型判断动作，批次记录和助手结果引用在同一个 SQLite 事务提交，提交后才启动制作。目录修订及各章冻结的来源也在相应受理事务中核对。

恢复时还要区分等待工具回执的 Rig 检查点和已经交接的领域工作。前者从原调用身份重放，后者保留原制作状态，由用户显式继续。对应的事务和恢复回归见[批次受理测试](../../../src-tauri/src/chapter_audio/batch.rs)和[助手工具回执恢复测试](../../../src-tauri/src/ai/assistant.rs)。


## 2026-12-08：失败提示与同会话重同步

macOS 隔离窗口使用本机返回 HTTP 400 的测试模型连接复现失败。修复前同一次失败显示了 SDK 的底层错误和工程助手的可重试提示。工程助手现在只显示自己的失败提示。复测时，滚到较早的历史消息后等待请求失败，结果卡保持挂载，阅读位置保持不变。

宿主报告订阅断档时，客户端需要重读同一会话并订阅权威快照。旧逻辑在这一路径也清空 runtime，导致已显示的回复短暂消失并重新挂载。当前运行已结束且无待答项时，同一会话重同步通过快照按消息身份更新原节点。当时对运行中或有待答项的会话仍重建 runtime。运行中断档的处理已由下节替代。

历史失败从宿主运行和消息状态恢复。原生窗口重开后可见历史失败标记、最新失败提示及先前结果卡。订阅读取失败提供重新读取会话，保留最新可用内容。浏览器回归覆盖失败终态保持原节点、恢复待答后提交、订阅读取失败后的只读重试和重开后显示旧失败。[浏览器回归](../../../e2e/assistant/session-recovery-regressions.spec.mjs)

## 2026-12-11 助手运行中重连与步骤滚动

CastGlean 的 AG-UI 适配器使用 `@assistant-ui/react-ag-ui 0.1.10`。运行中订阅断档时，先清空会话再重放会卸载整条回复，丢失步骤展开状态和键盘焦点。过早结束旧订阅还会把未结束的活动短暂显示为已结束。现在先断开失效的 IPC 订阅，取得同会话权威历史后交接，以已有回复的持久 ID 重放。切换到另一个会话仍按新身份读取。[会话恢复](../../../src/hooks/use-ai-session.ts) · [桌面订阅](../../../src/lib/ai/agent.ts)

交接旧观察器时，前端消息状态可能短暂变为已结束。运行反馈以宿主当前运行对应的最后一条助手消息为准，尚未收到宿主快照时采用流状态。这样重放同一调用可保留扫光文字节点。折叠组在标题显示该调用，展开后由工具行指示。成功收起过程也依赖宿主的运行和回复终态。用时取 SQLite 中本轮创建与结束时间的差值，在重新打开会话后仍可显示。过程与最终正文沿用同一批节点，折叠只改变可见性，结果操作保留。

2026-12-11 以 ZCode 4.2.0（`82a618d4`）源码替代早先根据截图推断的分组规则。相邻思考和普通工具组成摘要，正文、子任务及交互卡分隔操作组。组头在工具间隙保留上一项，结构闭合后展示分类计数。长组在内部跟随到末尾，用户上翻后暂停，单个工具的长输出仍可独立阅读。工作状态放在本轮末尾，计时复用宿主的创建时间。创建时间为保证排序可带九位小数，结束时间存为整秒。宿主测试覆盖实际创建的任务及旧的整秒记录，两种格式下 607 秒均可正确恢复。[用时回归](../../../src-tauri/src/ai/service.rs) · [ZCode 分组](https://github.com/zai-org/ZCode/blob/82a618d4/packages/ui/src/v4/conversationAssistantWorkItems.ts) · [ZCode 展开与滚动](https://github.com/zai-org/ZCode/blob/82a618d4/packages/ui/src/ToolCallBlocks/ToolSummaryRow.tsx) · [活动时间线规格](../../../openspec/specs/assistant-activity-timeline/spec.md)

上翻读取上一页时，活动订阅直接接收合并后的快照；空闲会话按已有回复身份重放。宿主游标和渲染后的消息可能分两次更新，最后一页要等旧消息插入后再移除翻页按钮，否则视口会提前被钳制到顶部。运行的观察器重放也不应触发新发送时的贴底。

回归使用合成工程，延迟读取历史并逐帧检查正文、焦点和阅读位置，随后追加消息、检查展开步骤和输入草稿。另有阶段内连续追加、长组末项的滚轮与键盘可达性、单条工具输出滚动以及待答恢复的检查。[运行中重连与步骤](../../../e2e/workspace/agent-composer.spec.mjs) · [审批与恢复](../../../e2e/assistant/session-recovery-regressions.spec.mjs)

macOS 系统 WKWebView 在独立窗口加载同一合成工程，延迟历史响应后重新订阅并追加正文。连续采样 26 帧，正文节点、可见度、会话滚动位置、单条长输出的阅读位置、两处展开项与焦点均保持，草稿保留，宿主启动请求共一次。该检查使用夹具 IPC，真实模型网络与打包版另验。

同日对齐 ZCode 后，用真实的子任务结束事件复现了另一处闪动。SDK 依次等待生命周期回调，曾在完整消息快照抵达前渲染一次局部内容，导致工具详情和最终总结重新挂载。桌面助手将同一宿主帧内的展示回调和消息快照一并应用。在工具详情内阅读时，即使会话恰好贴底，焦点仍优先于自动跟随。[展示适配器](../../../src/lib/ai/transcript-agent.ts) · [视口跟随](../../../src/components/assistant-ui/elements/thread.aui.tsx)

系统 WKWebView 两次复测分别连续采样 25 帧与 26 帧，均未出现正文消失、位置跳动、展开状态或焦点丢失。长工具输出保持在 100 CSS 像素的阅读位置，草稿保留，宿主仅收到一次启动请求。完成后总结沿用原节点，重新打开过程后工具详情仍在原位。该次使用合成宿主数据。

### 子任务观察与导航

ZCode 4.2.0 的委派行按根、父、子会话身份打开只读详情，支持从详情继续进入下一层。运行状态面板按执行身份停止单项任务，目录区分运行中和已结束。CastGlean 在同一右栏切换层级，目录读取宿主记录，正文按所属回复和调用 ID 从已订阅的嵌套消息取出。观察视图复用主会话订阅，返回时恢复入口焦点。若任务在查看期间结束，目录会重新分组，返回要能找到移动后的同一任务。[ZCode 委派行](https://github.com/zai-org/ZCode/blob/82a618d4/packages/ui/src/v4/ConversationAgentToolCallRow.tsx) · [ZCode 只读会话](https://github.com/zai-org/ZCode/blob/82a618d4/packages/ui/src/app-shell/SubagentSessionSidePane.tsx) · [本地导航实现](../../../src/components/assistant-ui/thread/subagent-panel.tsx)

在 macOS 系统 WKWebView 中用合成 IPC 同时派发两个子任务，其中一个再派发下一层。读到第二层时上翻到 100 CSS 像素，延迟历史响应并在重新订阅后追加正文。连续 31 帧中，已有段落沿用原节点，阅读位置保持稳定。逐级返回后主会话仍在 200 CSS 像素处，工具组、失败详情和草稿都保留，启动请求共一次。另有浏览器回归覆盖跨层追问、单项停止失败后重试、历史翻页和主运行结束时遗留的运行中快照。[子任务交互回归](../../../e2e/workspace/agent-composer.spec.mjs)

### 稍后发送与宿主接续

2026-12-11，工程助手以 ZCode 的会话计划、任务状态与可编辑队列为参照。已结束的订阅可能先于下一轮启动关闭。宿主在同一 SQLite 事务中创建运行并移除队首，提交后发出会话标识；界面重读队列，与已显示运行比对后重新订阅。消息内容、模型与原章节随队列项冻结，窗口切换或退出不会改变收件目标。待回答和审批以未消费的中断为准。[队列实现](../../../src-tauri/src/ai/queue.rs) · [工作状态规格](../../../openspec/changes/add-assistant-work-management/specs/agent-workspace/spec.md)

在会话底部展开工具详情并保留输入草稿时，WebKit 曾在重连中把正文移动 32 CSS 像素。读取历史期间隐藏「完成后再做」会令输入区变矮，滚动视口随之增高，浏览器会收紧贴底时可用的滚动范围。按钮现在由当前任务和草稿决定是否显示，读取期间只改变可操作状态。中文亮色桌面和英文暗色窄窗下重复延迟重连，Chromium 6 次、WebKit 8 次均通过。系统 WKWebView 的合成 IPC 窗口分别检查根会话 45 帧和二级子任务 30 帧，正文、焦点、滚动位置和展开状态稳定。[逐帧回归](../../../e2e/workspace/agent-composer.spec.mjs) · [计划、队列与审批入口回归](../../../e2e/workspace/assistant-work.spec.mjs)

### 真实桌面连模型验收

2026-12-11 在 macOS Tauri 开发窗口使用本机 Magpie 的 `zcode/GLM-5.3-Flash`，以两章独立测试书稿实跑四次。每次均从会话输入框发起主任务，运行中发送补充，再用「完成后再做」排队。隔离工程与真实宿主共用正常的执行、SQLite、IPC 与恢复路径。通过暂缓窗口的订阅确认触发宿主重置，并将历史回显延迟 450 ms。

首次采样 104 帧，正文节点、展开项和焦点保持，阅读位置却移动了 430 CSS 像素。随后两次诊断均未复现同样的位移。宿主快照会把运行中的补充显示为用户消息，视口现在只在初次显示或本地发起新请求时主动滚到底部；平时贴底的读者继续跟随输出。最终实测连续触发两次订阅恢复，约 9.2 秒内采样 373 帧：可见段落和会话滚动位置位移均为 0，已展开步骤、焦点和未发送草稿保持。另一次诊断在主任务完成并接上排队消息时，滚动值保持，原段落随布局下移约 45 CSS 像素。该观察发生在回合切换。模型服务断网和应用重启另验。

最后一轮根计划 4/4 完成，两项并行子任务分别发布了所属章节的分析。两次计划更新参数被宿主拒绝，后续更新成功。主回复按中途补充列出两章各自的物品。队首只启动一次，完成后队列为空，末条回复显示约定的核对文字。通过子任务详情逐一打开两份分析，核对了中央正文标题和对应章的原文，并返回原会话。第一次打开结果时发现前端把完整 `SourceBinding` 传给了只接受 `start`、`end` 的 `ByteRange` 参数，真实宿主拒绝了额外字段。现在仅提交所需范围，回归断言覆盖该边界。[结果导航与重连回归](../../../e2e/workspace/assistant-work.spec.mjs)

## 2026-12-12 工程助手的本轮输入和审批焦点

适用于 CastGlean 0.1.0-rc.16、AG-UI client 1.0.4、assistant-ui React AG-UI 0.1.10。桌面调用 `agent_start` 时无需转发 SDK 的整页消息。宿主已有权威历史，整页转发会让待确认请求的冻结、传输和查单随聊天长度增长。[`AgentRequests`](../../../src/lib/ai/requests.ts) 仅保留本次文本或中断回答，重试和压缩不发送旧消息。回执丢失时按原请求查单。核对失败时保留待确认请求，重连只读历史。

从另一会话切回待审批任务，历史页可能先在消息尾部挂载临时审批卡，正式消息到达后再把审批卡挂到对应回复中。仅凭 DOM 中已有触发按钮就移动焦点，会展开即将卸载的卡片。用 Chromium 桌面夹具连续复现三次，均观察到触发按钮被替换。[`CastingApproval`](../../../src/components/assistant-ui/tools/casting-approval.tsx) 用 `aria-busy` 标记官方 runtime 尚未恢复对应中断的阶段，切换会话时等该标记解除再展开并聚焦。修复后三次均由正式审批卡的复选框获得焦点，覆盖亮暗主题与 1024、1280 宽度。该观察不涵盖原生 WebView 或读屏软件。

相关自动化见 [请求与历史回归](../../../tests/unit/ag-ui-agent.test.mjs)、[宿主录制帧](../../../tests/unit/agent-host-frames.test.mjs) 和 [会话切换](../../../e2e/workspace/assistant-work.spec.mjs)。[本轮验证范围](../../../openspec/changes/simplify-agent-boundaries/validation.md) 另列。
