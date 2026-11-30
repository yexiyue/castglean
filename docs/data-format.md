# 工程与离线数据格式草案

## 本地数据库

应用私有目录中的 `castglean.sqlite3` 使用 SQLite `user_version` 标识当前结构。当前版本为 **16**。空库以事务创建当前结构；v11 起在同一事务内逐级增量升级（v12 增加会话摘要列，v13 增加章节音频任务的沿用与采用字段，v14 增加逐单元合成配置和任务模型摘要，v15 增加章节群体音色设置，v16 为该设置补记来源摘要），更早的版本拒绝打开并保留原库。工程、来源、分析、助手任务、音色绑定和章节音频均由宿主持久化；队列由 Apalis 独立初始化。原始小说和解码正文保存在受控文件中。

不兼容版本的原生启动提示支持「备份并重置」。应用先取得当前数据目录的运行锁，用户确认后检查版本、归并 SQLite 日志并关闭连接，把原库移入同一数据目录下的 `database-backups/schema-v<版本>-<随机后缀>/`。重启后按当前结构创建空库。仅移动数据库，保留工程源文件、音色、音频、应用设置和模型目录。其他启动错误继续使用退出提示。

工程和分章诊断主链已改用新数据库与通用 AI 协议。`local_project_*` 支持本地工程创建、列表、查询、小说导入、信息/目录修改和单步撤销，提交成功后自动保存。旧 Recovery、旧 `.castglean` parser/打开保存 IPC 和最近文件列表已移除；没有迁移、双写或工程导出。既有用户文件不会自动扫描或删除；任务完成状态及平台边界以[验证记录](knowledge/lessons/local-storage-windows-validation.md)为准。

新来源位于应用数据目录 `project-sources/<sha256>.raw` 和 `<sha256>.txt`，两套摘要分别校验；路径由宿主推导，不使用数据库中的外部路径选择文件。先以不覆盖已有文件的方式完整发布，再事务提交元数据；失败可留下未引用文件，本轮不自动清理。撤销 JSON 不嵌入正文，通过原来源元数据和摘要读取文件。当前目录、卷、章节、编辑状态与工程 revision 一次提交，修改使用期望 revision 条件更新；来源 id 不得重绑定不同内容。查询列表只读工程元数据，正文解码、摘要验证与文件读写在 IPC 的 blocking 工作中执行。

本地工程新入口现将查询投影放在 `project/query.rs`：列表只返回名称、修订及来源/章节计数，不读取正文；工程快照返回来源摘要、目录和编辑设置，不含全文。`project/edits.rs` 处理信息、规则、边界和人工卷修改，目录、撤销、revision 与命令回执共同提交；相同命令重放原回执。正文分页通过来源所属工程及数据库 hash 选择不可变 UTF-8 文件，拒绝跨工程来源和损坏摘要。

TXT 选择先冻结原始字节，仅在当前宿主内存保存待确认文件（总量至多 128 MiB，单文件至多 32 MiB），预览与确认不重新打开外部路径；尚未确认的选择不承诺跨进程恢复。确认发布原始/UTF-8 文件后，在同一事务写来源、分章、编辑状态和导入回执；失败保留选择供重试，成功释放选择。相同 command id 可在选择释放后重放结果，重复并发确认只提交一次。前端主链已接新入口；宿主返回提交快照后显示自动保存。

通用会话用例已接入 `ai_sessions`、`ai_messages`、`ai_runs`。会话按工程、任务类型及可选章节隔离；消息有稳定 ordinal、版本及 parts，历史按 ordinal 向前分页，恢复结果带同一读事务取得的会话 sequence 与最近 run。发送命令只采纳新增用户输入和显式绑定，不采纳客户端 system/工具历史；用户消息与 queued run 同时提交。相同 request_id 只重放相同请求，不同内容返回冲突；重试/继续创建关联旧记录的新 run，并保留累计用量统计。错误只返回已知分类，未知内容退回 unknown。新的分章工具和 Apalis Worker 已接入；前端分章诊断已接通用会话协议，桌面回归仍在进行。

`ai_runs.budget` 使用版本化 Ledger：`version: 1`、`total` 累计用量统计、当前执行的 `turnRequests` 和可空的 `requestInputBytes`；会话只保存累计用量统计。实际 HTTP 请求字节数替换本次预留字节，重复记录同一请求字节不会重复累加；重试继承会话总量，仅重置本次执行的轮数。2026-11-07 起请求、工具尝试和结果字节作为观察统计，不再设置正常会话的单轮/累计配额；未知 Ledger 版本仍拒绝读取/修改，不自动重置。消息通过 id/期望 version 更新，已完成事实不能覆盖；执行写入以宿主实例和 generation 作为事务栅栏。运行中取消仅提交 cancelling 意图，不能由 IPC 提前确认本地工具已退出。

应用初始化时使用独立 `ai-runtime.lock` 保证只有一个活跃 AI 宿主所有者。带检查点、尚未交接专业子任务的工程助手主运行回到 queued，由持久 Worker 重新领取。其他旧宿主的 running/cancelling 执行转为 interrupted，保留预算及已完成工具，未完成消息和工具标记为中断。原有 queued 意图照常派发。模型历史投影只重建完整调用/结果配对，失败结果带错误标记，截断工具和未完成助手正文不作为已完成历史发送；UI 历史仍完整保留。

分章候选使用 `split_proposals` 的版本 1 内容：章节、卷、规则、人工修正、异常和增删行摘要；不包含正文。候选与工具成功 part、结果引用及结果字节计数在同一事务提交。查询时按当前工程 revision/来源摘要计算 stale；采用、放弃通过独立 IPC，聊天文字不具有采用权限。已完成工具事实不随候选采用/撤销而改写，界面应通过候选引用查询当前状态。

2026-11-17 起 agent UI 唯一边界为 AG-UI。`agent_start` 接收标准 `RunAgentInput` 与宿主配置/期望修订，`input.threadId` 为会话身份，`input.runId` 为受理幂等身份（不要求 UUID）；仅新增用户输入与持久中断回答可进入执行，客户端 system/工具历史无权覆盖宿主事实。TS 直接用官方协议类型；Specta 只生成应用信封，第三方协议载荷为 unknown。内部消息 parts 是持久业务事实，不是第二套 UI 协议。

2026-11-26：章节归属、预审和选角的模型可见文字与思考复用已有 `Text`、`Reasoning` 消息部件及 AG-UI 投影。按持久消息 ID 与子调用 ID 归因。任务结果仍是同次提交的独立引用，任务主动结束、用户取消和执行失败各有判定。读取历史使用原有消息表和快照。

流式回复先公布持久消息 ID，再发思考、正文和工具生命周期。只有能通过父工具关联到主消息流的委派使用子代理事件作用域。快捷任务和无父工具的预审使用主消息作用域，快照和任务状态仍保留其持久调用 ID。增量与重放共用该投影。

`AgentFrame` 将独立 cursor、restore、权威 `AgentPage` 与标准事件分开。Page 包含 native messages、应用 records（状态、用量与结果引用）、run、runs、contexts、invocations、interrupts、before。消息、运行和 sequence 在同一读事务取得。`runs` 只查询本页消息涉及的现有 `ai_run` 与最新运行，提供冻结目标、状态、配置与 retryOf；历史前置加载按 run ID 合并，不新增目标/步骤表，也不以当前章反推历史目标。文本及可见 reasoning 使用标准 START/CONTENT/END 事件维持 runtime 当前回复归属，工具使用标准 TOOL_CALL_START/ARGS/END/RESULT 维持无正文根回复与嵌套调用的可回答关联；增量只发送新增调用/结果，每次提交另发送权威 `MESSAGES_SNAPSHOT` / `STATE_SNAPSHOT`，结合 `RUN_STARTED/FINISHED/ERROR`、`SUBAGENT_STARTED/FINISHED/ERROR` 形成完整恢复边界；当前生产端不发送 JSON Patch、退役 THINKING 或 AI SDK chunks。

流缓冲至多 32 个会话、每会话 8 个订阅，每个订阅最多 8 个未确认提交包。新订阅总是重建当前完整边界；游标跳跃或慢消费者收到 reset 后只读重连。不保存另一份持久事件日志，权威事实在 SQLite。关闭订阅只解绑，不取消后台 run；显式停止才发送 `agent_cancel`。提交后通知失败不回滚业务，订阅与发布互斥，并每秒核对持久 cursor。

每个 run 的父 agent、每个专业调用各有独立稳定助手消息；工具循环更新所属生产者消息，不把父子或预审合成同一消息。`ai_invocations` 保存子任务身份、父任务、发起工具/消息与生命周期，`ai_messages.subagent_run_id` 保存归因。usage 的各项可空，不把未知用量记零；新请求先清除上一请求用量，累计请求统计独立保存。受理响应丢失只调用 `agent_request_status` 核对，不因重连重发模型请求。

`ai_interrupts` 将标准中断与原 thread/run/子调用持久关联。`request_input` 工具在同一事务记录完成工具事实与问题；真正中断以 suspended 子任务及 interrupt run outcome 结束并释放名额，候选待人工采用属于计算成功。回答通过 `resume` 与 Continue 在新 run 受理事务中恰好消费一次，继续可复用原子任务身份；回答不授予采用候选的权限。

选角试听通过 `ai_interrupts.request` 的 `casting_audition_approval` 中断保存计划，`metadata.castingAuditionPlan` 记录目标、来源、试听文本、模型、设备及冻结摘要。回答随继续运行的受理事务写入 `response`，其中 `castingReceipt` 记录拒绝反馈，或本次批准的条目、实际 Studio 请求与尝试 ID。进度和结果写入 `castingPreviews`，以运行租约校验。已批准的音色和模型来自宿主计划，回答只能选择条目及编辑文本。候选入库与绑定采用另由显式命令提交。

选角步骤列表以 `ai_invocations` 的调用身份定位，读取选角审批中断、批准回执及试听结果。AG-UI `STATE_SNAPSHOT` 的 `castingProgress` 反映当前运行已批准、已处理和失败的试听数，运行结束后仍按已提交回执投影。建议是否已保存由结果引用决定。

试听 WAV 先写同目录临时文件，完整后发布到应用数据目录的 `casting-previews/`，按尝试 ID 寻址。建议只引用宿主确认的目标和音色。设计候选元数据随结果保存，采用时读取实际试听的 WAV，保存到同一稳定库资产 ID，再提交带期望修订的绑定。重启时保留最新建议和未完成计划引用的文件，替代建议中的失效试听仍保留历史状态。播放为受控媒体副本，共用 Studio 播放租约。

历史 schema v9 曾增加 `ai_sessions.protocol_version`、消息归因列和上述两表。新会话版本为 1，迁移旧会话默认版本 0；旧行原样保留，列表、恢复、准入与领取均排除旧执行，不转换历史、不继续旧任务。正文/来源、人工编辑、领域候选和声音引用不改写。未知数据库版本会阻止自动初始化。

采用在同一事务内更新目录、编辑状态、撤销、revision、候选状态及 `command_receipts`；撤销恢复原目录并推进新 revision，不回退历史或已完成消息。回执结果为 `{version:1, projectId, revision, resultId}`，只保留已提交结果身份；相同命令重放原回执，不重新读取正文或重复推进修订。不同操作/内容复用 command id 返回冲突；回执失败则业务修改全部回滚。旧诊断入口已移除；桌面流程是否验收完成以专项记录为准。


## 专业任务执行（2026-11-09）

工程助手、显式分章和章节归属分析共用宿主任务派发与独立子Agent执行设施，2026-11-17 UI 边界和持久归因已由上述 AG-UI 契约替代。分章模型上下文按同session和trigger_message_id选择尝试，仅投影完整工具事实；原会话历史不删除。章节归属分析仍用格式6阶段检查点，共享`ai/agent`源码纳入实现摘要；旧实现完成阶段不能冒充新实现继续，不恢复在途工具循环。可观测与正式评测边界见[专业任务决定](knowledge/decisions/professional-ai-tasks.md)。

## 章节归属分析（2026-11-08）

正式章节归属分析冻结输入只接受 `formatVersion:2, protocol:2`，`promptVersion` 必须匹配当前核心协议。旧输入、旧JSON窗口和历史journal不再支持专用查询或恢复，不自动迁移或删除原记录；用户可显式创建新的分析任务。归属版本保存绝对 UTF-8 字节范围。包含群体台词的版本使用 `formatVersion:3`。其余版本按是否含有宿主未标注占位继续使用 v2 或 v1。三种格式沿用同一份版本、当前指针和历史表。未标注占位使用 `kind:unassigned` 与 `attribution.state:unassigned`，保持未审阅，模型输出协议仍仅允许旁白、台词和内心独白。需要回到旧客户端时使用升级前备份。

群体归属仅用于台词。v3 的 `attribution.state:group` 内联保存群体 ID、名称、场景源文锚点及 `mode`（`chorus` / `anonymous`）。同一分析版本中的相同群体 ID 必须携带一致的群体记录。群体 ID 独立于全书角色。模型在窗口内通过源片锚点声明群体，或显式引用提供的本章群体 ID。已知群体作为分析上下文冻结，重试可从完成窗口重建后续窗口的身份上下文。批量归属复用章节修订、回执和撤回记录。

工程会话的 `workspaceContext.selection` 可冻结原文来源、绝对 UTF-8 选区和归属修订。选区建议的工具结果跟随会话保存。原文附近上下文从权威来源按范围读取，采用复用现有 `assign_range`，无新增工程数据表或标注格式。

`chapter_analysis_run_diagnostics` 与 `chapter_analysis_ai_review` 只投影章节归属分析进度、脱敏trace和只读预审建议；不把建议自动写入标注。评测见[正式评测契约](desktop-studio/ai-evaluation-contract.md)。

`analysis_inputs` 与通用 run 意图同时提交，明确区分 analyze/discuss；正常聊天不执行整章分析。正式章节归属分析窗口格式为 **8**，工具协议为 `chapter-attribution-tools/2`。首个请求前保存完整计划、角色和别名摘要、配置和生成参数摘要。每窗完成归属分析与独立只读预审后一次写入 `outcome`。重试校验来源、版本、计划和摘要，复用完成窗口并从头执行未完成窗口。工具操作去重在活跃草稿内处理。旧格式窗口拒绝恢复。整章完成并复验原文后沿用原事务发布。源片为整数索引，宿主转换为绝对UTF-8范围，分析/候选/审阅结果不修改正文；重叠只读上下文从权威来源重新构造，不写入检查点。定位证据明确标记为宿主来源定位，不能冒充模型语义论证。每个独立Agent最多32工具/3次失败校验，40轮防空转；不设累计token或整章墙钟配额。HTTP后台单请求仍有600秒传输保护，显式输出上限保持配置值，未知容量不虚构8k默认。

每次尝试以独立trace键保存脱敏的阶段、开始/最近观测时间、模型请求前规范输入摘要、真实提供的工具Schema摘要/数量、完成/未知用量及耗时。工具消息仅存参数/结果摘要、大小、主机错误码和耗时，不重复存read_source正文。进行中耗时随查询增长；中断/失败保留已观察下界，不完整用量不记零。计数是Agent模型调用和工具尝试，传输字节由既有wire台账记录，不把主机耗时解释为纯模型推理时间。AI预审建议只供人工核对，界面按原目标章定位，不自动采用。详见[正式章节归属分析接入](knowledge/decisions/chapter-agent-production.md)。

消息协议新增 `type: result` 和受控 `ResultReference {kind,id,summary}`，分析引用 kind 为 `chapter_analysis`。它映射成 AI SDK `data-result`，不会伪造一对工具调用和结果，模型历史投影忽略该展示引用；原 text/tool 消息保持原语义。目录查询只返回摘要，标注/证据按范围读取；待审阅列表按游标读取现有版本，不触发模型。

验证覆盖宿主契约、Unicode、范围与引用、人工修正及重分析冲突、采用与撤回，以及事务失败不发布成功。实际路由的合成 IPC 浏览器闭环和真实模型公开短章抽样通过；macOS 原生导入、修正、重分析采用与撤回及重开已通过，其他平台未验收。覆盖边界见[验证记录](desktop-studio/chapter-analysis-validation.md)和 OpenSpec 任务。

## 本地工程与来源

当前工程通过本地 id 访问，没有工程文件打开、保存或最近文件协议；旧 `.castglean` 和 `chapter-imports` 目录不扫描、不迁移、不删除。新库由 `database/schema.rs` 检查结构版本，不兼容的版本明确停止初始化。

来源保留稳定 id、文件名、编码、原始字节摘要与 UTF-8 摘要。原始字节和解码文本分别发布到 `project-sources/` 下的摘要路径，发布完成后才提交数据库引用；原始文件移动不影响读取。正文不 trim、不改变 BOM、CRLF/CR/LF 或 Unicode，每个来源只保留一份不可变正文。列表与快照只返回元数据，正文按有界行页读取并校验所属工程、摘要与 UTF-8 范围。

章节保存稳定 id、title、sourceId、半开 UTF-8 字节范围 start/end、零基标题行 heading、volumeId 和 predecessorIds。每来源完整分区，范围不遗漏、不重叠且位于字符边界。卷只分组；人工修正包含 sourceId、line、include 和可空 title/volumeId，排除标题不删除正文。目录编辑、撤销和修订一起提交，单步撤销仅引用来源摘要，不复制全文。相关纯校验位于 `project/document.rs`，其中内存聚合类型不构成可移植文件解析器，也不导出到 IPC。

输入文件上限 32 MiB，解码来源 64 MiB，累计 UTF-8 128 MiB，最多 128 来源和 10,000 章。目录/范围校验失败时不发布成功状态；先发布文件后事务失败时可留下无引用不可变文件，不扫描或删除用户旧数据。容量与桌面验收边界见[分章验证记录](desktop-studio/chapter-splitting-validation.md)。

## 工程级 AI 助手上下文（2026-11-08）

新会话使用 `taskKind=project_assistant`、`chapterId=null`。每次 `StartRun.workspaceContext` 保存 `action=auto|split|analyze` 与可空 `chapterId`，参与请求幂等哈希；运行的来源摘要和工程修订仍由宿主冻结。显式分析在接收事务冻结 `analysis_inputs`，自然语言通过 `analyze_chapter` 工具在当前运行中冻结后交给相同 Worker 执行，重复/跨工程目标拒绝。显式重试复用旧目标及已验证输入，普通后续对话使用本次上下文，不能带回上一任务的 graph 检查点。

`ai_sessions(project_assistant)` 只分页返回当前工程的工程助手会话。分章和章节分析专业任务使用独立类型与查询，不混入工程助手会话列表。运行上下文按页返回并随流式更新合并；结果目标由宿主查询。

## LLM 配置

模型可选 `advertisedReasoning` 保存 OpenAI 兼容网关明确声明的可编码档位，记录协议、规范化端点、实际模型 ID 和档位数组；缺省表示无网关声明，旧配置可读。协议、端点或模型不匹配时宿主拒绝，档位变化参与请求修订与运行租约快照。`ultra` 当前不写入或映射。

模型列表查询可使用未保存的协议、地址和临时凭据；沿用已有密钥时从凭据库读取，查询不写配置。服务返回的上下文或输入容量作为新选模型的可编辑窗口值；返回的输出能力上限仅供列表展示，不自动设置请求的 `maxOutputTokens`。无数据时保持未知。

`llm-connections.json` v1 属于应用配置，不进入工程；保存多连接、多模型、默认引用、修订与分项探测结果。密钥仅存系统凭据库，JSON 使用不透明引用和待清理引用日志。换密钥先登记新引用，再写凭据、原子发布配置，最后清理旧引用；失败保留旧配置。活动任务固定配置，不因默认模型改变而切换服务。浏览器仅保留示例预览，不读取或导出真实工程，不实现正文校验或模型执行。

## 引擎设置 engine.json v1

`src-tauri/src/engine/config.rs` 实现的引擎设置文件保存在应用配置目录（`engine.json`），UTF-8 JSON、snake_case 字段：

```json
{
  "version": 1,
  "settings": {
    "cache_dir": null,
    "data_dir": null,
    "app_cache_dir": null,
    "download_endpoint": null,
    "download_token": null
  }
}
```

`settings` 的五个字段均可空。`cache_dir` 为共享 Hugging Face Hub 缓存，`data_dir` 为应用持久数据根，`app_cache_dir` 为应用可再生缓存根；空值使用各自默认路径，非空值必须为绝对路径，三个根目录不得重叠。`download_endpoint` 为空使用官方端点，非空必须是无内嵌凭据的 http(s) URL；`download_token` 仅保存在本机应用配置目录。设置通过同目录临时文件原子替换；版本、字段或值无效时按默认值处理。

Hub 目录与下载源在没有模型任务时保存生效；应用数据和应用缓存目录在重启后整体切换，当前进程继续使用启动时的目录。切换不迁移或删除旧数据。数据库、工程来源、音色库和章节音频属于应用数据；引擎校准和试听临时文件属于应用缓存。设置可清理设备校准记录及失去租约的旧试听临时文件，不删除共享 Hub 资源或持久音色；本次不提供共享模型文件删除。旧 Hub 缓存下的 `castglean/` 原样保留，不自动迁移或读取。

## 音色资产与多音色包 v2

音色资产由 TaleChime 的无模型 `VoiceLibrary` 管理，CastGlean 显式传入应用数据目录 `voices-v2/`，与工程文件及可切换的模型缓存目录分离。音色身份不绑定某个后端；模型专用参考编码是可再生缓存，不进入包。

当前只支持记录 `talechime/voice/2` 与包 `talechime/voice-bundle/2`。不读旧格式、不转换或删除历史目录；旧包报版本错误，输入保持原样。记录目录内包含原始 `reference.wav` 与 `voice.json`。记录的私有 DTO 包含格式标识、资产信息、本机导入时间和本地导入来源键；调用方经只读资产访问器消费，不依赖这个磁盘布局。

`.voice` 是自包含 ZIP：`manifest.json` 的 `assets` 数组列出音色；`voices/<id>/reference.wav` 存放精确录音。资产包含稳定 ID、名称、准确转写、可选描述、来源、原始创建时间、声音内容摘要、完整资产摘要、录音大小与时长。包不包含本机导入时间、本机路径、凭据、模型权重、模型专用缓存、任务或角色绑定。摘要证明一致性，不证明发布者身份。

一次最多 32 个包、合计 256 个资产，单清单最多 4 MiB、清单合计 16 MiB，单 WAV 最多 64 MiB，输入文件和解压音频分别最多 1 GiB。检查在归档目录分配前限制物理条目数与目录大小，并拒绝重复路径、非法身份、未声明文件、未知字段、版本错误、摘要不符和损坏 WAV。压缩输入与录音均冻结为受限暂存；预览不写正式音色记录。

导入先解决本地与批内冲突，再逐项暂存、同步与原子发布。完全重复返回已有本地 ID；同 ID 不同声音仅允许跳过或以新 ID 导入，默认不覆盖元数据。内部来源键保证作为新音色导入后重试不连续复制。取消保留已完成项，报告列出每一选择项的真实结果；应用重启重新读取资产，不自动恢复内存任务。

导出先冻结所有选中资产，再在目标同目录生成完整包，完成后才原子发布；替换已有目标需要明确确认，禁止把导出目标放在音色库内部。失败或取消不发布部分包，不破坏原目标。当前格式的暂存目录用租约避免清理活动写入；旧的当前格式 scratch 文件仅在超过五分钟且没有活动租约时回收，不扫描历史音色数据。

## 资源准备任务记录 v1

应用配置目录 `resource-preparations.json` 保存 version 1 和 tasks 数组。每条包含
`cache_dir`、类型化 `target` 与应用资源状态；target 为
`{ "kind": "synthesis", "backend": "moss", "model": "nano-candle" }` 或
`{ "kind": "design", "engine": "qwen-voicedesign" }`。

## 章节音频

数据库以当前实体一次创建章节音频任务及单元表。v14 将模型资源与文本算法身份冻结到有声单元。续跑要求逐单元计划一致。实现见 `src-tauri/src/chapter_audio/`。

- `chapter_audio_runs` 每次生成一行：工程与章节、冻结的 `analysis_version_id` 与 `source_sha256`、旧配置列 `backend` / `model` / `device` / `text_semantics`、任务模型摘要 `models`（去重后的后端、模型、设备 JSON 数组）、`status`（`queued` / `running` / `cancelling` / `cancelled` / `failed` / `interrupted` / `succeeded`）、`stage`（`queued` / `loading` / `generating` / `concatenating` / `finished`）、`unit_count` 与 `completed_units`、可空的 `failed_index`、`error`、`final_media_id`、`final_duration_ms` 及起止时间。`error` 是宿主的稳定失败码（如 `unit_synthesis_failed`）；`error_detail` 保存引擎/IO 原始信息截断（500 字符），仅用于诊断，不进入界面。部分唯一索引 `chapter_audio_single_active` 保证全局至多一个 `queued` / `running` / `cancelling` 任务。
- `mode`（`narrator` / `multi_role`）和 `source_id` 都是必填。旁白任务的 `analysis_version_id` 为空，身份仍由来源及章范围、实际声音、执行配置与单元计划确定。按方式读取任务，续跑与播放通过具体 run id 核对。
- `chapter_audio_units` 每个合成单元一行，`(run_id, index)` 唯一：所属分析片段 `segment_id`、源文件内的绝对 UTF-8 字节范围 `range_start` / `range_end`、起点行号 `line`、目标 `target_kind`（`narrator` / `character` / `group_chorus` / `group_anonymous`）与目标 ID 列 `character_id`（群体填群体 ID，旁白为空串）、计划时解析出的预置音色 `voice`、冻结配置 `config`（后端、具体模型、设备与模型资源/文本语义身份的 JSON 对象）、`status`（`pending` / `done` / `failed` / `empty`）、可空的 `media_id`、`duration_ms`、`error` 与 `error_detail`（同上，仅诊断）。同一任务的单元范围首尾相接并恰好覆盖章节；不保存正文，文本始终按范围从不可变来源读取。`empty` 表示该范围只有空白，不合成但保留覆盖。
- 产物位于应用数据目录 `chapter-audio/<run_id>/`：单元 `unit-<四位序号>.wav`，全部必要单元成功后拼接的 `chapter.wav`。均为 16-bit PCM WAV，采样率与声道取自模型输出（Kokoro 为 24 kHz 单声道）。文件先写入 `.wav.tmp`，同步后改名发布；记录只在文件发布后更新。
- 媒体身份是宿主签发的 32 位十六进制串，随单元或任务持久保存。`chapter-audio` 协议只解析已签发且文件仍存在的身份；映射在启动时从数据库重建，文件缺失时查询结果不返回该身份。
- 启动时把上次进程遗留的活动任务标为 `interrupted`，保留各单元状态。用户显式继续时，宿主按任务 ID 核对制作方式、来源与范围、适用的分析版本、后端与模型、资源和文本语义版本及逐单元计划；一致时复用已完成单元。不一致时提示用户生成新版本，每次新生成使用独立任务。现有任务和文件保留。
- v14 增量迁移追加两个可空字段，旧音频、版本和编排原样保留。旧任务的有声单元通过任务级列解读配置，仍需与当前资源和文本语义身份一致才可续跑或沿用。新任务由单元的 `config` 提供权威执行输入，任务级旧配置列用于兼容存储。原生单元音频可具有不同采样率和声道，整章物化与导出按正文顺序使用同一格式转换规则。
- 任务种类与版本采用（schema v13）：`chapter_audio_runs` 另有 `parent_run_id`（沿用来源，可空）、`inherited_units`（直接沿用音频的单元数，不含空白）、`dropped_pauses`（派生时因锚定边界消失而未继承的停顿数）、`redo_indexes`（实际重新合成的单元下标，JSON 数组）、`kind`（`generation` 整章生成 / `redo` 按当前计划局部重做 / `retake` 同输入重录）与 `adoption`（`none` / `adopted` / `pending` / `rejected`）。部分唯一索引 `chapter_audio_adopted` 保证每章每种制作方式至多一个 `adopted`。迁移时把每章每种方式最近一个成功任务标为 `adopted`，更早的成功任务保留为历史版本。同秒成功的任务以 v12 原有的任务 ID 排序决定采用版本。
- 发起命令 `chapter_audio_start` 按意图区分：`resume`（续跑同一计划）、`fresh`（按当前计划新建，可带沿用来源 `inherit_from`）与 `retake`（对完整且与当前计划一致的当前采用版本重录指定单元）。沿用要求同章、同制作方式及同一不可变来源。有声单元逐一比较原文范围、实际音色与完整冻结配置，来源音频可打开时才沿用。沿用的音频先落为派生任务目录内的独立副本（同卷硬链接，失败回退复制）并签发新的媒体身份，再与任务、单元同事务提交；来源任务及其音频不变。
- 整章生成与局部重做成功时在事务内复核归属与声音，一致才成为当前采用版本，原当前采用版本回到 `none`；重录成功时为 `pending`，等待用户决定。`chapter_audio_adopt` / `chapter_audio_reject` 是幂等命令（`command_receipts` 的 `chapter_audio_adopt` / `chapter_audio_reject` 保存请求指纹与结果）：采用要求版本完整且与当前归属、声音一致，并在同一事务内让原当前采用版本让位；放弃只作用于待采用版本。任何决定都不删除音频。WAV 导出只接受当前采用且与当前计划一致的版本。
- 章节状态是最近一个未放弃的任务；重新采用更早的版本时回到该版本。`chapter_audio_versions` 返回某种制作方式的版本列表（不含已放弃版本）；`chapter_audio_check` 在给出沿用来源时返回可沿用与需重做的单元数及重做位置，只读，不建立任务。

`chapter_group_voices` 以工程、章节、群体 ID 和绝对 UTF-8 字节范围为键，使用 `(-1,-1)` 表示共用设置。设置另存来源摘要，读取仅使用和当前有效来源匹配的设置。v15 中可从历史归属唯一查证的群体设置回填摘要，其他设置保留并停用。单句覆盖按精确台词范围匹配，依次使用单句覆盖、群体共用音色和工程旁白音色。工程旁白继承随实际合成计划解析，无需另存绑定。归属修改或分章使键不再匹配时，设置停止生效。单元记录实际音色，历史播放仍从冻结版本读取。

工程助手通过只读 `chapter_audio_recent_tasks` 查询当前工程最多五项持久音频任务。活动任务优先，其余按结束时间倒序。响应包含原运行的公开视图与首个仍可读取的已完成单元索引；试听按原运行 ID 重读状态和冻结播放计划。此视图沿用现有音频表、媒体身份和启动恢复，不新增消息记录或数据库表。

## 声音绑定与选角建议

- `voice_bindings` 每目标一行（`project_id` + `target_kind`(`narrator`/`character`) + `character_id`，旁白用空 character_id 保证 SQLite 唯一性）；`content` 为版本化 JSON：音色引用（`{"kind":"library","id"}` 或 `{"kind":"preset","backend","model","voice"}`）、来源（manual/建议 run）、时间戳，`voice: null` 表示保留历史的解绑状态。行内 `revision` 递增；`voice_binding_edits` 记录 before/after 与操作（bind/rebind/unbind），命令走 `command_receipts`（操作名 `voice_binding`、`voice_binding_profile`），携带期望工程修订与期望行修订，冲突即拒绝。
- `character_voice_profiles.content`：画像建议层（文本、来源 human/suggestion、时间戳）；人工编辑不被建议直接改写，画像不属于角色身份数据。
- `casting_inputs` 以 run_id 为主键存冻结输入（已校验入库角色及别名（包括保留 AI 来源的 candidate）、`evidenceSources`（按角色保存原分析版本来源摘要与 UTF-8 字节范围）、当前绑定/画像快照、音色目录快照、角色摘要）；重试复用原冻结内容；证据文本在执行时从冻结坐标对应的不可变正文校验读取，不重新采样当前归属。旧中断输入缺少必要字段时明确失败，不迁移或删除记录。`casting_suggestions` 以 run_id 为主键存不可变建议记录（逐目标画像建议/候选音色排序/设计草稿、宿主剔除清单、角色与目录摘要），读取时按当前目录与角色摘要计算 stale，不存储失效状态。发布事务含 run 结果引用与 `casting_publish` 回执。
- 音色入库要求非空描述：设计路径自动带出，导入路径逐项补填（决定携带 `description`，发布后经 `describe` 写入）；`VoiceLibrary::describe` 修改描述会重算资产摘要、不改身份。删除被工程引用的库音色在宿主侧被拒绝并返回引用清单（`voice_bindings` 全表按引用键过滤）。

统一日志（`host-logging-and-diagnostics`，2026-11-11）：宿主以 tracing 为唯一门面，
日志写入平台日志目录（macOS `~/Library/Logs/<bundleId>/castglean.log.<日期>`），
按天滚动、非阻塞写线程，启动时清理超过 7 天或总量 32 MiB 的旧文件；`log` 门面
依赖经 LogTracer 汇入，TaleChime 性能事件走 `talechime_perf` target（DEBUG 档，
`--verbose` 打开）。级别与字段规范见变更 design.md D2；隐私红线：只记 id 与度量，
小说正文、LLM 请求/响应与凭据永不落盘。panic 记录到同一管道与 `last_panic.txt`。
"导出诊断信息"打包最近日志与 manifest 摘要（版本/平台/schema 版本/引擎盘点），
导出前向用户展示清单。日志不属于工程文件。

网络任务保存 Downloading 的文件和字节进度。重启将未完成下载转为 Paused，等待用户手动继续；新任务不执行本地转换。为读取已有记录仍保留 Preparing、Interrupted 及其阶段字段，历史 Preparing 重启后显示为 Interrupted，不自动执行。

任务身份与事件序号只在本次进程内分配，快照重连恢复当前事实；旧任务的迟到更新不能覆盖暂停、取消或重试。取消下载先等待任务退出和断点保存；令牌、端点、签名 URL 和私有音频不写入日志。

不读取、迁移或改写旧 `resource-downloads.json` 和 `model-downloads.json`。
新日志损坏时拒绝覆盖。底层网络断点仍归 TaleChime/HF 缓存管理；日志版本变化不删除
或移动模型文件。准备失败与就绪资源盘点分别表达，不从历史日志推断模型可推理。

### Rig 执行状态

`ai_runs.agent_checkpoint` 保存工程助手主运行的私有 JSON 文本。运行态包含 Rig 0.47 的 AgentRun、冻结提示及可选的流式文字回退位置。完成态只保留交接标识，宿主提交终态后清空该列。检查点可能包含工程私有文本，只留在本机数据库。

进入工具前先保存已完成的模型轮。每个工具以运行、轮次和 Rig 调用 ID 派生身份，领域写入和工具消息回执同事务提交。重新领取后从同一消息读取回执，核对工具名和参数，补交 Rig 应答。没有已提交回执的待执行调用可以执行，原有工具尝试计数保留。崩溃发生在模型流中时，恢复丢弃该轮未确认文字并重发请求，保留已发生的请求计数。已交接的专业任务继续使用领域恢复。

### 工程助手上下文压缩

`ai_sessions.context_summary` 保存 Rig 摘要消息、覆盖的模型历史前缀长度、SHA-256 和写入摘要的 run ID。宿主读取完整历史并复核摘要覆盖前缀。发往模型的历史由该摘要、未压缩轮次和当前 AgentRun 内容组成，工具调用与结果通过配对校验。原消息表、工具回执、领域结果与对话分页继续保留。

配置模型窗口后，请求达到预留输出空间的阈值会尝试压缩。手动压缩经同会话任务队列执行，不创建用户或助手消息。摘要请求计入实际请求次数。压缩结果写入后，可恢复的运行重启时复用已保存摘要。摘要只保存在本机数据库。 生成摘要和恢复检查点仍使用受 64 MiB 结构边界约束的完整历史。这一边界也适用于已经保存过摘要的会话。

### LLM 请求身份与凭据发布结果

连接及模型的显示名不参与请求修订，模型列表重排不改变身份；协议、端点、模型身份/实际 ID 集合或密钥改变才推进连接请求修订。活动引用持有原快照；这些请求字段在占用期间禁止更改，显示名与全局默认可修改。

凭据替换先登记待清理引用，写入系统凭据后再发布当前连接引用。最终 JSON 发布失败不改变旧连接及其密钥；重开仍识别孤立引用，用户可显式重试清理。移除连接但凭据删除失败时，快照的 `cleanupRequired` 保留为 true，界面报告尚未完成密钥清理。缺失/锁定凭据均不等同于用户选择无密钥。

新任务入口的队列 payload 只有 run_id，max_attempts 为 1。派发器按 queued 意图恢复，30 秒后可重投未领取任务，领取 CAS 阻止重复模型执行；开始前按连接准入，每连接至多一项、全局至多两项，不让同连接等待耗尽两个 Worker。模型配置在领取后重新取得租约并核对修订；取消先持久化，再通知内存 token，收尾等待本地工具退出。分章工具的候选和成功引用在同一事务发布；工具回调身份取自 SDK 调度钩子，模型参数不能提供调用身份。分章检查点为 `{version, phase, last_tool}`，记录乐观锁版本、当前阶段和最后完成工具身份。候选与工具位置原子提交，恢复 Validate 时直接校验，Review 结束后由待处理中断决定 run 状态。窗口关闭统计从数据库计算 queued/running/cancelling，模型配置租约仍阻止修改，但不重复计入同一后台任务；等待输入、失败和中断不占执行名额。本机桌面验收证据与其他平台边界见[验证记录](knowledge/lessons/local-storage-windows-validation.md)。


### 可选模型上下文与输出参数（2026-11-07）

LLM 模型条目增加可空、缺省可读的 `contextWindow` 与 `maxOutputTokens`，正整数或 null。前者用于正常会话窗口显示，并供章节分析保守规划分窗，不作为一般聊天的本地准入阈值；后者仅在显式配置时附加到正常模型请求，改变它会推进连接请求修订。默认窗口未知、输出参数不设置，服务商实际限制和必要协议默认仍适用。正常会话不再按 2000 字、8KiB、8/64 请求或累计工具配额阻止继续；16MiB 消息文档与 64MiB 模型历史/传输为结构资源边界，不代表模型容量。详见[决定与验证](knowledge/decisions/ai-conversation-controls.md)。


LLM模型增加缺省可读的 `reasoning`（缺省 `lowest`）：宿主根据精确供应商/模型能力目录解析最低支持档位，前端显示宿主允许项并可选择 `provider_default`；未知模型不发送思考参数，不能按名称猜测任意网关能力。仅调整思考强度可在执行期间保存并推进配置修订，在途租约保留旧选项，后续任务采用新值；端点、凭据和模型替换仍遵循忙碌保护。`reasoningCatalog` 是宿主只读能力投影，不是前端可写供应商参数。目录与供应商真实执行需要分别核验。

## 后端类型边界

窗口JSON由SeaORM `FromJsonQueryResult`映射为 `WindowRecord`，拒绝未知结构；只通过保存分析、保存预审、追加trace更新，所有写入仍在租约/依赖校验事务内完成，不接受任意字段patch。生成配置为宿主模型DTO与Rig GenerationOptions；失败和未知用量不补零。预审恢复时重新校验来源与身份，不能仅因JSON解析成功就跳过校验。旧格式不继续、不迁移、不删除已有工程或来源。

工具参数通过Serde类型解码，Schemars与Rig `args_schema`生成工具Schema。动态身份枚举和候选跨字段条件在生成后追加。章节归属分析 typed Tool适配器保留原始JSON的缺失/null/空数组区别；类型错误进入同一计数、审计和修复反馈路径，不绕过32工具/3次失败校验限制。原始正文和模型解释不写入拒绝audit。

## 分章工具调用边界

分章Agent工具参数从Rust DTO解码并生成Schema，真实工具输入保留原始JSON，解码或作用域拒绝仍保存Failed事实与真实尝试。错误返回安全宿主码，不暴露供应商正文或Serde中的非法输入。目录、上下文、检索及受理/提交结果由固定DTO序列化，既有字段命名不变。明确允许null的边界标题/分卷字段保持含义；可省略但非nullable的目标chapter_id拒绝显式null。

分章范围只有六个分章工具，工程助手范围可额外读取/请求归属；宿主在执行时再次核对范围。同run工程助手候选与分章会话候选共用原发布事务，不能因创建候选自动采用。候选格式继续使用 v1。升级后老版 graph-flow 检查点无法继续执行，用户可发起新的分章诊断。

## 章节制作编排（chapter-audio-workbench，实施中）

历史 schema v8 曾增加 `chapter_audio_runs.revision` 与 `current_index`：前者为单调更新修订，后者为真实在途单元索引，恢复/终态清空，不从完成数量推断。新增 `chapter_audio_arrangements` 以 run id 关联不可变来源/分析/单元计划，保存独立 revision、停顿列表及最近编辑的撤销内容；命令回执保存请求身份与结果。旧任务默认无停顿，旧音频和正文不改写，新任务不隐式继承旧编排。停顿是边界后的额外静音，不替代模型句读；合法范围 0–10000ms、10ms 步长，0 表示删除。迁移失败事务回滚，不重建用户数据库。

编排 `content` / `previous_content` 为 `{ "version": 1, "pauses": [{ "afterIndex": 1, "durationMs": 500 }] }`。停顿列表按边界排序且唯一；未知版本、非法范围/时长和重复边界拒绝。任务 id 引用不可变来源、分析版本与精确单元计划，因此未经沿用建立的新任务不会继承旧停顿。以已有任务为沿用来源派生时，锚定单元的结束字节在新计划中仍然存在且仍是安全边界的停顿写入派生任务的修订 1（不可撤销，因为它不是用户的编辑），其余停顿舍弃并计入 `dropped_pauses`；来源编排不变。`command_receipts` 的 `chapter_audio_edit` 保存请求指纹及编排结果，重放命令不重复推进修订；撤销恢复最近编辑前的内容并推进新修订。

播放计划由宿主输出有序 audio/silence 条目及缺口位置，静音是受控媒体身份对应的真实 PCM WAV；播放和导出的有效停顿时长均按采样帧取整。静音缓存位于所属任务目录，不覆盖单元或旧整章文件。WAV 导出任务保存本进程可查询的状态与冻结编排修订，最多保留 32 项，达到上限后在下一次导出前清理终态任务；不自动重启或跨进程续写文件。进度以写入临时输出的 PCM 帧计算，完整同步并原子发布后报告成功。文件定位接受成功的导出任务 ID，由宿主解析实际输出路径。

## 直接章节编辑（2026-11-13）

`character.status=candidate` 继续表示 AI 来源，不再限制配音绑定、声音画像、选角输入或后续分析上下文；不得批量改成 confirmed 来伪造人工确认。下拉修改仍通过带修订和幂等身份的 `chapter_analysis_edit` 提交并产生人工保护。同来源重分析保存原始模型版本后，自动发布未受保护差异的合并版本；原始版本唯一关联 run_id，合并版本 run_id 为空，`analysis_edits.operation=auto_analysis` 支持单步撤销。人工保护差异保持原值；来源范围变化继续保存独立候选。没有数据删除或旧音频迁移。

### 听书位置

宿主将最近一次连续播放的位置原子保存到应用配置目录的 `app-state.json`。可选的 `bookmark` 包含工程、章节、章节标题、音频版本、单元序号及单元内毫秒偏移。预览单句音色不更新书签。恢复前重新读取该版本并检查媒体。
