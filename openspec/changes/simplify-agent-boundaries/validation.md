# 工程助手边界重构验证

2026-12-12，macOS arm64，Rust 1.99.0。基线是 `3ae2aadd` 之后已经完成的[第二轮 Rust 审计](../refactor-rust-audio-host/validation.md#第二轮宿主审计)。工作树包含这两轮修改。

## 首轮接线与数据范围（章节任务拆分前）

- 桌面发起只用 `agent_start`，受理状态由 `agent_request_status` 核对。通过 `specta_export` 重新生成 [bindings.ts](../../../src/lib/bindings.ts)，差异只有删除 `chapterAnalysisStart`。前后端需配套构建。批处理和委派工具仍使用宿主内部的章节分析入口。
- [请求回归](../../../tests/unit/ag-ui-agent.test.mjs) 给上行输入放入长历史、伪造的转发字段、系统消息、工具结果和额外状态，逐字段核对实际 IPC 请求。测试还覆盖重试、压缩两次丢回执、身份过期和读历史过期。[录制帧回放](../../../tests/unit/agent-host-frames.test.mjs) 核对中断回复只携带回答和继续身份。录制数据未改动。
- [宿主订阅测试](../../../src-tauri/src/ai/stream.rs) 覆盖无人订阅时跳过投影、会话之间不互相阻塞确认与解绑、最后一位读者离开释放容量、快照与订阅交接及慢读者重置。[压缩测试](../../../src-tauri/src/ai/assistant/tests/context.rs) 核对短会话无需请求模型，手动压缩计量不创建助手回复，失效租约不能继续记账。
- [审批焦点回归](../../../docs/knowledge/lessons/ag-ui-runtime-restore.md) 在 Chromium 中连续三次复现过早聚焦临时卡片。修复后连续三次聚焦正式审批卡。未增加延时，也未放宽焦点断言。

## 请求体对照

Chromium 加载项目的 `AgentRequests`，在发送边界截取请求。用相同的工程、章节、模型、会话和请求标识发送「检查章节」。每轮历史由 50 个汉字的问题与 500 个汉字的答复组成，未使用私人正文。旧逻辑按原字段构造整页请求，新逻辑捕获实际传给启动函数的对象。按 `JSON.stringify(request)` 的 UTF-8 长度计量。

| 已有对话轮数 | 原请求字节 | 当前请求字节 | 当前上行消息数 |
| ---: | ---: | ---: | ---: |
| 0 | 378 | 378 | 1 |
| 10 | 17,708 | 378 | 1 |
| 100 | 173,858 | 378 | 1 |

该对照只覆盖桌面向宿主提交的请求体。实际大小仍随当前文本、标识和选区等字段变化。没有测量下行帧、模型服务商输入、内存峰值或端到端耗时。

## 首轮 ohmyrust

对独立目录中的宿主源码、测试、构建脚本和 Cargo.toml 执行无配置审计。299 个文件，0 个错误，30 个警告，全部为 `CLONE_DENSITY`。逐条比较规则与相对路径，全部与两份配置相符，无冗余条目。手动压缩单独执行，常规助手把已注册工具之后不再需要的运行字段直接移交给 Hook 与 Rig 会话，删除 `ai/assistant.rs` 豁免。仓库根和宿主的 `ohmyrust audit --strict` 均通过，MCP 审计结果一致。没有引入新豁免。

## 首轮自动化检查

- `cargo fmt --all -- --check`、`cargo clippy --locked --all-targets -- -D warnings` 和 `RUSTDOCFLAGS="-D warnings" cargo doc --locked --no-deps` 通过。
- `cargo test --locked` 默认特性下，库测试 592 项通过、15 项忽略。绑定导出 1 项通过。语音模型测试 1 项通过、2 项忽略。合计 594 项通过、17 项忽略、0 项失败。另跑的 9 项订阅与手动压缩测试包含在总数内。
- `pnpm exec vitest run` 使用默认超时，31 个文件、149 项全部通过。早先与外接盘链接并发时，组件动态导入超过 30 秒，加长一次命令超时后通过，最终使用原始命令复跑也通过，未改项目超时配置。
- Playwright 使用 Chromium、两个 worker，覆盖 `e2e/assistant`、工作台的 `agent-composer`、`assistant-work`、`sample-hooks`，以及章节的 `chapter-agent`、`recovery-actions`、`manual-attribution`、`selection-attribution`。初跑发现审批焦点丢失和一次设置入口加载超时。修复并加入只读示例的检查后，全组同一次执行 86 项通过，无重试。
- `pnpm lint` 与 `pnpm build` 通过。Vite 仍提示部分产物较大以及中文翻译同时被静态和动态导入。
- `openspec validate --all --strict` 通过 65 项。

## 首轮验证边界

测试程序由本机 runner 临时复制到内置盘运行，避免外接卷动态加载停顿。未修改 Cargo 配置。浏览器使用 Tauri IPC 夹具，模型测试使用本地受控响应。未验证真实服务商、实际模型推理、原生 WebView、Windows CUDA、读屏软件或人工听感。沿用前一轮记录的 macOS 缺少 `nvcc` 限制，不把默认特性验证标为全特性通过。


## 工程助手与章节任务

2026-12-12，接续首轮重构。执行路径见[知识库决策](../../../docs/knowledge/decisions/assistant-chapter-jobs.md)。以下结果单独记录，不沿用首轮通过数。

- 桌面只创建工程会话。单章和多章朗读都取得批次引用。工具和快捷分析共用任务服务。后台补分析保留自己的执行身份和用量。旧分析会话、文本匹配捷径、专用朗读事件和单章音频回执组件移除。
- 新版 Specta 命令接受两种进度目标。宿主更新五份协议录制帧，记录本轮上下文，移除旧会话字段。前端按绑定的原章节查询，打开检查器后即使对话不再更新也能观察预审与分析阶段。
- ohmyrust 无配置检查覆盖宿主源码、测试、构建脚本和 Cargo.toml，共 305 文件。0 个错误，27 个警告，均为 `CLONE_DENSITY`。两份配置同步移除 `ai/assistant/tools/analysis.rs`、`ai/assistant/tools/professional.rs` 和 `chapter_analysis/execution.rs` 三条过期记录。根目录和宿主目录的严格审计及 MCP 结果均为 0 错误、0 警告、27 处豁免。
- `cargo fmt --all -- --check`、`cargo clippy --locked --all-targets -- -D warnings`、`RUSTDOCFLAGS="-D warnings" cargo doc --locked --no-deps` 和 `specta_export` 通过。最终绑定已移除 `listen_range` 与旧的章节启动命令。诊断和只读预审改用分析任务 ID。
- 以默认并发和 `-- --test-threads=4` 分别运行 `cargo test --lib --locked`，两轮各 595 项通过、15 项忽略。另行运行 `specta_export`，1 项通过。运行已编译的 `voice_models` 测试程序，1 项通过、2 项忽略。按测试目标合计 597 项通过、17 项忽略。中途有一次诊断归档测试没有捕获预期日志，单独复测及这两轮库测试均通过，未确定偶发原因。
- [SQLite 队列回归](../../../src-tauri/src/jobs/runtime/tests/analysis.rs)核对批次补分析产生零条会话、消息和助手运行，重复投递不再请求模型。[工具回归](../../../src-tauri/src/ai/assistant/tools_test.rs)核对同一章跨入口排他、取消排空和列表逐章复用。[升级回归](../../../src-tauri/src/database.rs)核对 v24 工程和历史保留。旧专业会话不可列出、领取或恢复。
- 最终 `pnpm lint`、`pnpm test`、`pnpm build` 通过。外置盘并发链接时组件导入曾超过默认 30 秒，临时用 `pnpm test --testTimeout=180000` 复测。磁盘负载恢复后，用默认超时验证最终代码，31 个文件共 149 项通过。未修改项目超时设置。构建仍提示大分块和中文翻译静态、动态导入并存。
- Chromium 全量执行期间更新了测试选择器，已加载的中文连播用例仍查询 `data-analysis-run`，当次 338 通过、1 失败。按当前选择器 `data-analysis-job` 复跑工作台分析、会话消息和连播分析三个文件，16 项全部通过。新增的检查器场景验证切章后仍观察初始目标，不需要新消息推进阶段，且只发起一次请求。
- 协议录制测试比较反序列化后的逐帧值。原字符串断言在匿名化随机 UUID 后可能遇到对象键顺序不同，失败样本的 18 帧逐帧等价。数组、事件顺序、消息身份、字段和值都继续参与比较。进程恢复用例分开核对助手与章节请求，确认已提交任务只有一次领取、一次分析和一次预审，原调用通过已保存结果恢复。
- [聊天结果回归](../../../e2e/assistant/chapter-analysis-task.spec.mjs)按宿主回执同时返回 `record.results` 和 `tool.reference`，修复前命中两张相同结果卡。现在工具只展示进度和失败，已发布结果由原回复展示。单例复测通过，过程展开与收起均只显示一个归属入口。
- 修复后用 Chromium 和 3 个 worker 运行助手、工作台、章节分析与连播相关用例，101 项全部通过。覆盖中英文、亮暗主题、宽窄窗口、切章、取消和重连。此轮没有重跑其余全量用例。
- `openspec validate --all --strict` 共 65 项通过，`git diff --check` 通过。

本轮在 macOS arm64 上验证默认 Rust 特性。部分测试程序复制到内置盘执行，避免外接卷加载停顿。Chromium 使用 Tauri IPC 夹具，模型服务由本地 HTTP 测试响应代替。未验收原生 WebView、Windows、CUDA、外部服务商、真实模型权重或人工听感。

## 提交前复审

2026-12-12，审查基线为 `3ae2aadd`，包含宿主审计和助手重构两个活动变更。审查期间将本地修改接到远端 `8e9f5305` 之后。[引擎通道](../../../src-tauri/src/engine/resources/channel.rs)沿用远端的统一停止请求，保留情感模型的准备、验证和缓存失效逻辑。设置查询和写入回执共用一个视图构造函数。

### Standards

| 规范发现 | 处理 |
| --- | --- |
| 持久化工具意图变形后仍使用 v1，不符合 AGENTS.md 的版本化要求 | 工具意图升级到 v2，迁移时保留选角身份、收听身份和章节数 |
| 旧专业会话不再调度，残留的活动状态仍会触发工程删除保护 | [升级事务](../../../src-tauri/src/database/schema.rs)结清失去执行者的任务，不影响普通工程会话排队 |
| 旧批次的分析运行 ID 不能查询新任务，影响数据约定中的显式继续 | 批次迁移到 v2，只清除旧关联，保留逐章顺序、来源和音频引用 |
| 只在消息里复用回执，连续重试不能稳定复用已提交事实 | [分析工具](../../../src-tauri/src/ai/assistant/tools/analysis.rs)经同一受理入口为每次重试保存结果引用 |
| 章节执行身份字段公开，收尾写入未核对父租约 | [任务](../../../src-tauri/src/chapter_analysis/jobs.rs)隐藏身份字段，取消和失败在同一事务核对父租约与执行代次 |
| 进度读取失败可能被显示为准备中 | [进度读取](../../../src/hooks/use-analysis-progress.ts)区分未受理和读失败，保留上次观察，失败只重试读取 |

另外评估了四处可读性问题。合并选角执行前后的结果与待审批查询，命名逐章受理结果，状态迁移使用 `RunStatus`。保留队列针对两种任务的显式匹配，助手需要记录投递时间和取得父运行租约，收听分析以批次身份领取，两个分支的写入与恢复条件不同。

### Spec

| 规格发现 | 验证证据 |
| --- | --- |
| 历史中的 `listen_range` 可能令整页历史无法解码 | [升级用例](../../../src-tauri/src/database.rs)校验迁移后上下文可解码且保留章节和收听数量 |
| 旧专业运行可能永久占用工程 | 同一用例核对旧运行中断、已完成运行和普通排队运行保持原状态 |
| 旧连播记录可能使用失效的分析 ID 继续 | 同一用例逐项比较迁移后的批次 JSON，保留音频并解除旧关联 |
| 第二次重试可能重复分析已成功的章节 | [工具用例](../../../src-tauri/src/ai/assistant/tools_test.rs)连续重试两次，当前章和另一章引用均一致，发布版本数仍为二 |
| 多章工具整体成功可能掩盖个别章节失败 | [浏览器用例](../../../e2e/assistant/chapter-analysis-task.spec.mjs)用同名的两章验证中英文阶段与失败归属，成功结果只有一个入口，错误正文不会显示 |

另用浏览器先复现了迟到的会话列表覆盖新会话、连续两次读进度失败后停止更新。修复后两例均通过。历史翻页拒绝跨会话返回，并且只合并一次消息和记录。

### 复审后验证

- Rust 默认特性下 `cargo test --locked --lib` 通过 600 项，忽略 16 项。`cargo fmt --all -- --check` 和 `cargo clippy --locked --all-targets -- -D warnings` 通过。生成绑定与前一轮导出结果一致。
- 根目录与宿主目录的 `ohmyrust audit --strict` 均为 100 分。无配置审计覆盖宿主 306 个文件，27 项 `CLONE_DENSITY` 的规则和路径与两份配置逐一相同。
- `pnpm lint`、`pnpm test`（150 项）及 `pnpm build` 通过。构建保留大分块和中文翻译静态与动态导入并存的提示。
- Chromium 三个 worker 同次执行 111 项通过，覆盖助手、章节、工作台、连续收听和合并后的情感模型管理界面。预审和部分失败分别检查了中英文、亮暗主题的实际截图。两章同名的用例按完整标题和章序断言。
- `RUSTDOCFLAGS="-D warnings" cargo doc --locked --no-deps`、`git diff --check` 和 `openspec validate --all --strict`（67 项）通过。
- 复审后未重跑完整浏览器套件、绑定导出或真实权重测试。升级验证使用构造的 SQLite 数据，原生 WebView、Windows、外部服务商及听感仍待验收。
