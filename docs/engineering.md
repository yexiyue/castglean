# 工程组织与技术约定

更新：2026-11-09。只描述当前Tauri宿主、前端和正式评测的组织。

## 工程组织

单一 Tauri 2 应用，Node 依赖由 pnpm 管理：

| 路径 | 职责 |
| --- | --- |
| `src/` | React 19 + TypeScript 界面，只维护临时界面状态 |
| `src-tauri/` | Rust 宿主 crate `taletwill`（Tauri 2），负责工程持久化与后台任务 |
| `crates/emotion/` | Rust 情绪分类库与性能示例，独立运行时使用自己的 Cargo.lock 并与宿主对齐 Candle fork。检测命令见[包说明](../crates/emotion/README.md) |
| `src-tauri/src/main.rs`、`lib.rs` | 应用入口与 Tauri 装配，随实现按模块拆分 |
| `src-tauri/capabilities/` | Tauri 权限声明 |
| `src-tauri/tauri.conf.json` | 窗口、构建与打包配置，标识符 `com.yexiyue.castglean` |
| `docs/`、`assets/`、`openspec/` | 文档、品牌与 OpenSpec 变更管理 |
| `src/lib/bindings.ts` | tauri-specta 生成的类型安全命令绑定；`cargo test --test specta_export` 刷新，勿手改 |
| `src/routes/`、`src/routeTree.gen.ts` | TanStack Router 文件式路由；路由树由 vite 插件生成并随仓库提交，不入 Biome 格式化 |
| `src/locales/`、`lingui.config.ts` | Lingui 文案 catalog（源语言 zh，目标 en）；`pnpm i18n:extract` 提取 |

界面不直接改写权威工程文件，不重复实现核心校验；权威状态在 Rust 宿主，前后端通过显式命令与快照通信。浏览器仅保留示例预览，不实现真实工程的第二套校验、正文缓存或导出路径。分层边界与流畅性约束见[技术选型](desktop-studio/technology-choice.md)。

## Rust 目录与模块约定

### 本地数据库与 AI 模块边界

`refactor-local-ai-task-runtime` 采用 SeaORM 实体优先建模：`database/entity/*.rs` 每实体一个文件，`database/schema.rs` 负责新库初始化与结构版本检查。实体表达列、关系和索引，不直接作为 Specta IPC DTO，也不在 ActiveModel hook 中隐藏模型调用或业务采用。SQLite 与 Apalis 共用 SQLx 0.9 连接基础；队列表由 Apalis 自己初始化，应用实体注册不接管队列表。由 `Model::into_active_model()` 得到的可写对象里，没有显式 `Set` 的列不会写入 UPDATE：更新必须对每个要改的列显式 `Set`，不能先改模型字段再转换（2026-11-23 章节音频采用状态实测）。

事务由实际用例拥有，关联修改必须使用同一连接/事务；内部查询函数复用 SeaORM `ConnectionTrait`，不增加通用 repository 基类或为每张表定义 trait。正文范围和人工覆盖等纯校验不依赖 ORM、Tauri 或 WorkerContext。`ai` 拥有通用消息与执行语义，`jobs` 只拥有队列适配与调度，分章领域计算由 `novel_import` 拥有，工具与阶段编排归 `ai`。模块继续使用具名 `.rs` 门面，不照搬官方示例的独立 entity/api/migration workspace。

设计采用 KISS、DRY、YAGNI 与 SOLID 的职责/依赖边界：共享真实重复能力，接口只围绕实际替换点建立，不为预期业务创建层层空壳。详细职责与实施状态以 [设计](../openspec/specs/background-ai-execution/spec.md) 和 [任务](../openspec/specs/background-ai-execution/spec.md) 为准；主界面已接本地工程及共享 AI 协议，真实桌面验收仍须独立验证。

通用 AI 用例目前由 `ai/service.rs` 直接拥有跨表事务，`ai/history.rs` 做有界分页读取，[`ai/commands.rs`](../src-tauri/src/ai/commands.rs) 处理 IPC 和当前模型绑定。接受发送时，用户消息和 queued run 同时提交，重复 request_id 比较请求摘要；重试新建 run，不覆盖旧记录。SQLite 写用例先取得写锁再读判定状态，避免读快照升级写事务时的竞争；不把短事务扩展到模型请求或文件解码。消息工具 JSON 在绑定中使用 `unknown`，业务结果引用有独立类型，不为通用 JSON 放宽全局 BigInt 检查。相关行为以[会话测试](../src-tauri/src/ai/service.rs)为证据；Worker 已接入共享执行；前端通过 `DesktopAgent`、官方 AG-UI runtime 和 `use-ai-session` 接入。

`ai/runs.rs` 拥有执行租约和事务写入边界：`claim` 条件领取，`Lease` 的身份字段私有，后续消息、计数和检查点先在同一事务校验 owner/generation。领域用例可在此事务内同时提交候选，基础模块不反向依赖分章类型。`ai/budget.rs` 只执行确定性计数规则，模型对话由 Rig 会话日志持久化。`jobs.rs` 负责宿主所有者锁及启动恢复，`jobs/runtime.rs` 负责准入、可恢复派发和执行入口，`jobs/consumer.rs` 创建并监督 Worker。WorkerBuilder 在 spawn 前构造，运行在宿主 runtime；队列 payload 仅含 run_id，不把模型对象、正文或候选塞进队列。模型调用与工具扫描不占数据库写事务，handler 不自动重试已开始的执行。工具受理由宿主租约保护。专业工具以原调用身份冻结输入，退出写事务后进入领域服务。

跨表用例由最外层事务发布一次会话 cursor，不能由消息、预算、检查点 helper 各自递增，避免一次业务提交产生不存在的回放序号。执行写入通过 `ai/runs::commit` 统一发布 cursor；`ai/tools.rs` 只保存一次工具事实，通用完成回调不得覆盖领域已提交的结果引用。`project/partition.rs` 是人工编辑与模型建议共用的纯目录计算，`novel_import/splitting` 拥有候选校验、查询和人工决定，`ai/assistant/tools/splitting.rs` 持有分章工具的发布事务；`project/store::prepare` 在事务外完成来源验证和撤销元数据编码，`write` 可加入候选/回执事务。撤销序列化直接构造来源引用，不先复制全文再删除字段。具体故障回归见[候选事务测试](../src-tauri/src/novel_import/splitting/store.rs)。

[`ai/stream.rs`](../src-tauri/src/ai/stream.rs) 按会话协调历史快照和订阅登记。登记表只保存弱引用，读取数据库时不占用登记表锁。没有订阅者的提交跳过页面构造，后续订阅从 SQLite 恢复。提交包按 cursor 排序，`ai/protocol.rs` 定义 AG-UI 页面契约。`protocol/request.rs` 解析用户输入，`page.rs` 从权威记录装配页面，`transcript.rs` 生成有序消息，`events.rs` 维护恢复与增量事件的生命周期。执行租约在提交后通知 Hub，通知失败不能回滚已提交业务；缺口要求 resync，慢消费者由确认窗口隔离。Channel 的发送泵不持有执行事务或调度许可。

前端由 [`use-assistant-sessions`](../src/hooks/use-assistant-sessions.ts) 管理工程会话列表和草稿身份，首次发送才创建会话。[`requests.ts`](../src/lib/ai/requests.ts) 负责本轮输入、受理和查单，[`history.ts`](../src/lib/ai/history.ts) 合并历史和实时窗口，[`agent.ts`](../src/lib/ai/agent.ts) 连接 AG-UI 与 Tauri Channel。历史读取、翻页、StrictMode 清理和重连都不启动模型。

人工保护绑定源区间和字段。部分替换必须计算保护区间差集，保留两侧未替换部分；不能用“有相交就删除整条记录”代替范围更新。来源范围变化时，旧标注只作历史，不与新范围直接差异合并，重新发布需要显式审阅完整新范围。

依赖来源的 AI 执行必须在首个模型请求前核验受控正文，不能仅比较数据库中的摘要；检查点恢复也经过同一入口。磁盘读取放在 blocking pool 且不持有写事务，读取后按当前执行租约复核工程修订，避免跳过 prepare 或读取期间的人工改动绕过校验。

本地工程查询与 IPC 分开：`project/query.rs` 聚合列表计数并构造无全文的快照，`project/local.rs` 只装配宿主资源和命令；信息、规则、人工边界/卷修改走 `project/edits.rs` 的短事务与回执。`novel_import/selection.rs` 冻结有界原始字节，`novel_import/confirm.rs` 负责确认后的发布与导入事务。`project/text.rs` 只读取数据库归属和 hash 指向的单个来源，不为翻页加载整份工程或撤销正文；纯分页逻辑也供模型工具复用。

章节音频的预检在事务外读取源文件，新建、派生和续跑在 SQLite 写事务内复核章节范围与来源身份。引擎退出后仍未写成终态的任务由宿主在准入锁内恢复为中断，保留已完成单元。诊断 ZIP 在阻塞池流式打包，写入同目录临时文件，同步完成后替换用户选择的目标。

数据库初始化前取得数据目录的运行锁。初始化失败时隐藏主窗并显示原生提示，没有数据库状态时统一拒绝应用 IPC，避免启动 Worker 或访问未初始化的宿主状态。明确不兼容的版本可由用户确认归档并重启；归档必须在 SQLite 日志归并且连接关闭后进行。其他故障保留退出路径。

Windows 集成测试需要自己的 Common Controls v6 manifest：应用目标收到的 Tauri manifest 不会自动作用于测试目标。`build.rs` 只给 Windows tests 嵌入 `windows-test.manifest`，使链接文件对话框的导出测试可解析 `TaskDialogIndirect`。具体诊断与验证见[Windows 记录](knowledge/lessons/local-storage-windows-validation.md)。

macOS 调试构建与单元测试链接全部语音后端时，DWARF 展开表超过 Apple compact unwind 的 16 MiB 偏移范围。`build.rs` 仅在 macOS debug 配置关闭这一条链接提醒，链接器仍按 DWARF 展开。发布构建保留该诊断。

仓库根目录和 `src-tauri` 都可运行 `ohmyrust audit --strict`。两份 `.ohmyrust/project.json` 的豁免只按规则和精确的相对文件路径登记，变更时同步更新路径前缀。v0.2.1 按文件统计行数和克隆，也会把同文件内的同步操作关联到异步函数。复查时在临时目录复制宿主的 `src/`、`tests/`、`Cargo.toml`、`build.rs`，不带豁免配置运行 `ohmyrust audit --json`。按规则和文件核对命中次数与登记条目。克隆密度提示要区分共享句柄和深拷贝，阻塞提示要从调用方确认实际的运行线程。生产 crate 通过 Clippy 拒绝 `unwrap`、`expect`、`panic` 和跨等待持锁，冗余克隆检查覆盖所有目标。

排查本地章节任务时，先按 `run_id` 查 `chapter_audio_admission_conflict`，再查 `chapter_audio_recovered_unowned_runs` 和 `chapter_audio_recovery_retrying`。诊断 ZIP 失败查 `diagnostics_export_failed` 的 `stage` 和 `io_kind`。模型资源状态回执查 `model_update_unavailable`；LLM 请求使用 `http_request_id` 对齐 `llm_first_byte`、`llm_http_finished` 和 `llm_request_failed`，成功路径的时序由 `--verbose` 输出。

桌面命令和事件从 Specta 导出。生成时由 [specta_export](../src-tauri/tests/specta_export.rs) 接入[共享 IPC 入口](../src/lib/ipc.ts)。新增拒绝码时在 [ipc-fault](../src/lib/ipc-fault.ts) 判定系统故障、预期结果或宿主已报，并补充正反例。普通调用方保留原有恢复逻辑，不要再为同一拒绝手工上报。全局事件订阅由共享入口处理，非 IPC 的已处理异常才调用 `reportFrontendFault`。浏览器 SDK 负责使用分析，桌面错误授权、队列和网络投递由宿主统一处理。

宿主的业务故障使用[类型化分类](../src-tauri/src/telemetry/diagnostics/business.rs)或显式的 `tracing::error!(name: "host.固定分类", …)`。把报告放在能判断取消和终态的边界。已有独立报告的同一条本地日志才使用 `target: "reported"`，避免重复异常。通用层不读取动态字段，排查和验证见[覆盖表](posthog-release.md#覆盖范围与查找方式)。

采用 Rust 官方推荐的新项目模块文件布局：`document.rs` 表示模块入口；出现实际子模块后，再增加 `document/normalize.rs` 等文件，由 `document.rs` 声明。避免仅为一个模块入口创建目录；本项目统一使用具名文件而非 `mod.rs`，便于编辑器定位。[模块文件指南](https://doc.rust-lang.org/stable/book/ch07-05-separating-modules-into-different-files.html)

模块默认私有，仅为跨模块访问使用 `pub(crate)`，面向使用方的类型和函数通过 `lib.rs` 的 `pub use` 导出。有意提供模块命名空间时才用 `pub mod`，避免把内部文件布局提前变成公开 API。

领域类型实现时，为角色 ID、章节 ID 等不同概念考虑 newtype；正文范围、已校验结果等具有不变量的类型使用私有字段与校验构造函数。JSON 输入 DTO 与已验证领域对象按需要分离，反序列化成功不能直接代表业务校验成功。[类型安全](https://rust-lang.github.io/api-guidelines/type-safety.html)

模块按领域职责组织；小型 DTO 集合可集中定义，类型自己的构造、转换与校验和类型放在一起。不要因为文件名为 `types.rs` 就强制分离行为，也不要将无关流程和工具函数塞入其中。模块门面使用显式重导出，公开内容按实际调用需要选择；IPC 类型按命令可达关系导出，不依赖 DTO 的文件位置。共享记录时间由 `timestamp.rs` 提供 Unix 秒字符串，不归属于某个模型服务。

小型单元测试用 `#[cfg(test)] mod tests { … }` 就近组织。大型套件通过被测模块的 `#[cfg(test)]` 和 `#[path = "foo_test.rs"] mod tests;` 引入，也可放在 `foo/tests/` 下按主题分文件。共享夹具只在测试构建中加载。保留脚本、子进程按全名调用的入口，移动评测依赖时同步核对实现指纹。通过公开 API 验证的集成测试放在 crate 根目录的 `tests/`。测试正文使用允许公开分发的短样例，不把私人小说放入 fixtures。[Rust Book 的测试组织约定](https://doc.rust-lang.org/book/ch11-03-test-organization.html)

### 章节合成与朗读

`chapter_audio/plan.rs` 从原文与绑定构造单元，`plan/preflight.rs` 读取合成依赖，`plan/segmentation.rs` 划分朗读范围。`tts_routing/policy.rs` 负责设备选择，`engine/catalog.rs` 提供模型和文本处理修订。只有 `EngineConfig` 参与引擎复用，单段风格由 `style.rs` 管理。`reuse.rs` 判定续跑与局部重做范围，`admission.rs` 编排准入，`store.rs` 统一解读单元配置并负责提交时的复核和持久化。查询、文件暂存和任务状态转换分别由 `store/query.rs`、`store/staging.rs` 和 `store/lifecycle.rs` 处理。只读路由共享模型目录快照，资源订阅在副本上叠加变化。`tts_routing/observations.rs` 管理本机评价与耗时证据，`order.rs` 负责设置读写。盲听的请求冻结、记录读写和到期清理分别在 `voice_binding/comparison/` 的 `freeze.rs`、`records.rs` 和 `retention.rs` 中完成。

## 前端约定

通用操作用 Button，行或整卡命中区用 PlainButton。表单用 Field、FieldSet 和 Checkbox 等共享组件，折叠区用 Collapsible，进度用 Progress 或 CircularProgress，未知总量传 `null`。`check-visual-boundaries.mjs` 检查业务页重复实现，原生窗口按钮、目录树、时间轴及 Radio 的渲染目标按具体文件保留。

`pnpm lint` 会运行 `scripts/check-frontend-imports.mjs`。`lib` 依赖基础代码和领域契约，通用 hooks 可以依赖 `lib`，页面和组件消费二者。需要引用界面类型时，将窄数据契约放到拥有该数据的模块；静态检查覆盖类型导入、重导出、字面量动态导入和 `require()`。跨功能消费助手会话通过 `lib/ai/index.ts`，助手界面共享的选角与结构恢复表面由各自领域提供，工作台用窄回调提供播放会话，导入检查拦截助手直连工作台模块。架构复测应同时保留以 tauri-specta 生成绑定为参照的原口径与应用源码口径。每个诊断追到实际导入边或函数职责，再用领域回归验证。

路由用 TanStack Router 文件式路由（`src/routes/`，`autoCodeSplitting`，路由实例在 `main.tsx` 注册类型）。规划的顶层路由：`/` 工程列表、`/project/:id` 主工作台（角色/演绎/音频三视图内部切换）、`/voices` 音色中心（独立界面）、`/settings` 设置；播放器为全局常驻组件。样式统一 Tailwind CSS v4 工具类，类序与冲突由 Biome 的 Tailwind 规则约束。UI 采用 shadcn/ui 源码组件与 Base UI 原语：组件生成到 `src/components/ui/`，界面语义 token 定义在 `src/index.css`；组件与状态的视觉验收在真实页面进行，不维护独立展示页。状态方案仍随首个真实原型确定。

渲染后的 Markdown 使用项目持有的 `src/typeset.css`，由 `typeset` 类控制排版；需调整节奏时先修改该样式表（此前的 `typeset-chat` / `typeset-docs` 命名预设已随官方视觉基线移除）。Streamdown 保留链接安全、表格和代码块实现，工具卡在排版容器外；嵌入的组件使用 `not-typeset` 或 `data-not-typeset` 退出。小说原文不是 Markdown，不使用该排版层，原有空白、选择和 UTF-8 坐标验证必须继续通过。

表单使用局部 React Hook Form、Zod 和共享 `Field` 组件，不建立全应用的表单上下文。字段用 `FieldLabel` 与实际控件关联，说明和错误分别使用稳定 ID 并通过 `aria-describedby` 指向，错误时设置 `aria-invalid`；提交失败定位第一个可编辑的无效字段。校验规则保留结构化含义，面向用户的错误由 Lingui 在渲染时翻译，不把内部错误码或 Zod 默认英文直接展示。即时编辑、显式提交和消息输入分别按实际交互接线，不能把选择资源当成提交。

草稿由对应工程或桌面会话按稳定目标身份持有，临时弹层卸载或切换目标不能误清其他草稿；明确撤销和已确认的保存才清理相应输入。异步修改冻结目标、修订和操作身份，回执未知与保存成功后回读失败分开处理。凭据使用保持、替换、移除三态：现有密钥不回显，替换值只留在当前编辑会话和明确提交的宿主请求中，不写入持久草稿、日志或测试产物；关闭会话及进程恢复边界必须向用户说明。

`useWorkspaceState` 的更新先同步写入会话工作区，再通知当前视图，确保同一事件中更新并卸载时草稿不依赖 React 是否执行待处理的状态更新器。函数式更新连续执行时基于工作区中的最新值；同一组件更换工程或键时读取新作用域，旧回调仍写入原作用域。该 hook 不提供跨组件实时订阅，工作区仍只属于当前进程会话。

模型下载和探测统一匿名访问，界面、IPC 和持久设置不包含下载凭据。启动向导与「存储管理」复用下载源下拉框。下载源与目录共用一份草稿，一次保存或放弃，未修改的字段保持原值。

引擎设置在进程内以随机盐摘要核对请求身份并缓存成功和失败结果。失败可能发生在原子替换后，用户可重试原请求，或先读取当前设置再明确停止核对并继续编辑。

引擎设置快照携带进程内不透明版本，读取、版本比较和写入都经引擎线程串行处理；每次可能触及持久化的尝试都使旧版本失效，即使返回错误。过期草稿被拒绝并保留输入；进程重启后版本与回执重新生成，不支持跨进程重放或多进程同时写同一配置文件。

Biome 使用 `src/index.css` 识别 Tailwind 主题。业务界面采用官方语义颜色与间距工具类。共享组件目录允许官方 registry 样式。视觉边界检查继续验证业务代码中的固定颜色、内联样式和转发属性。

资源列表（模型中心的语音合成、音色设计和文本分析、音色中心的预置音色与我的音色）共用 `src/components/resource-list.tsx` 的骨架：`ListPage`、`ListToolbar`、`ListViewToggle`、`ListTable`、`ListCards`/`ListCard` 与 `ListPagination`，页面只定义各自的列与卡片内容，不另写网格、视图切换或分页。详情弹窗使用 `DialogContent` 的 `padding="none"` 接口。外观边界由 Biome 的两条 Tailwind 规则（`noTailwindRawColors`、`useTailwindStaticClassStrings`）和 `scripts/check-visual-boundaries.mjs` 检查：业务代码不得使用语义主题以外的原始色值与 black/white 工具类、任意视觉值、内联视觉属性和无法静态检查的 JSX 展开；`src/components/ui/**` 与收录的助手元素目录是定义层，按目录豁免，已有的展开按文件登记在 `scripts/visual-prop-spreads.json` 并限制数量，新增带 `{...props}` 的官方组件时同步登记。

助手侧栏的 `elements/task-card.aui.tsx` 与 `utils/task.ts` 源自 assistant-ui 任务卡 registry。任务卡沿用共享元素定义层的视觉豁免，图标由 IconMCP 提供。工作台活动槽位复用任务卡的只读转录，结果和操作由业务组件注入。

需要内部滚动区域的弹窗使用 `DialogContent` 的 `scrollable="standard"` 或 `scrollable="large"`，由共享原语统一高度与列布局；页面不得重新指定相同高度。分章方案的等宽对比使用标准双列布局。

Switch 的标准高度和选中滑块位移在主题与共享原语中定义；调用方通过 `size` 选择，不在页面重复计算控件尺寸。

导航目的地使用真实链接并通过 `buttonVariants` 复用样式，保留链接的键盘行为和当前页语义。

空状态和搜索无结果使用共享 `AppState`，在所属内容区内垂直居中。工具栏和操作区保持原位。资源详情中的长名称允许换行，避免依靠截断区分资源。


目录等仅显示图标的标签页使用 `TabsList` 和 `TabsTrigger` 的 `icon` 尺寸，统一行高、间距和点击区域。

工具栏中空间受限的原生选择器使用 `NativeSelect size="sm"`；调用方只负责宽度与排列，不重写字号和内边距。

真实 `<table>` 列表用共享 `ui/table` 原语：`TableHead`/`TableCell` 以 `width`/`tone`/`truncate`/`numeric`/`alignText` 变体提供视觉策略，调用方不传视觉 className；数量、时长、大小和时间用 `numeric` 加 `alignText="end"` 右对齐（变体不叫 `align`，避免与单元格的废弃 HTML 属性撞名）。粘性表头由 `TableHeader sticky` 配合使用方的内部滚动容器提供，粘性表头用不透明底（`bg-muted`），避免滚动内容从表头下方透出。表格在状态列用 `TaskRing` 展示阶段与真实进度。资源卡、详情和独立任务用 `TaskProgress`。两者共用数值与无障碍语义，未知总量不展示百分比。分页状态用「渲染期比较 resetKey/行数并重置页码」的派生模式，不写重置副作用。

资源列表的分页由 `useListPagination` 管理：页长经 `useWorkspaceState` 记在列表作用域的 `rowsPerPage`，筛选摘要（`resetKey`）或页长变化时在渲染期回到第一页，页码收敛到最后一页；页码序列由 `lib/list-pagination.ts` 的 `pageList` 生成，首页与末页恒在、当前页前后各一页。底栏由 `ListPagination` 渲染：只有一页时只留条数，条数超过最小页长才出现每页行数，用官方 `Select size="sm"` 并向上展开（底栏贴近窗口下沿）。页码贴齐内容列右缘：`ui/pagination` 的 `Pagination` 默认 `mx-auto w-full justify-center`（整块居中的示例形态），放在左右分栏的底栏里要传 `className="mr-0 w-auto"`；只改成内容宽度而不收掉居中，页码会落在计数右侧剩余空间的正中，既不居中也不靠右。底栏容器带 `flex-wrap`，计数与页码放不下同一行时页码整组换行（`mr-0` 让换行后仍贴右），不横向溢出。

`ListToolbar` 的右侧操作组靠右锚定（`ml-auto`），换行后也靠右，组内控件的横向位置只取决于它右边的元素；不要在组内靠左放置位置必须稳定的控件。控件下方会追加状态文字时（如音色导出），外面包一层固定高度的容器并让动作按钮距顶 2 px，否则工具栏的垂直居中会让按钮在状态出现前后上下移动。嵌在随页面滚动的表单里的小列表用 `ListTable` 的 `fill={false}`（按内容撑高、不内部滚动），名称放在外层的带名称区域上，不加分页底栏。改共享列表组件前先查它的全部使用方，例如 `DesignResources` 同时服务模型中心与创建音色页。

表格整行可点必须用行级 `onClick`（`TableRow interactive` 只提供 `cursor-pointer`），不用「首格按钮 `::after` 铺满整行」的拉伸覆盖层：WebKit 忽略 `<tr>` 上的 `position: relative`，覆盖层会逃出整行、铺满窗口，点击任意位置都触发行内操作，而 Chromium fixture 不会暴露该差异。行级处理遇到 `button`/`a`/`input`/`[role='checkbox']` 等行内控件时交回控件自身，避免勾选框误开详情。详见[表格行整行可点的 WebKit 限制](knowledge/lessons/webkit-table-row-positioning.md)。

带粘性表头的内部滚动区必须同时满足两点：滚动容器留出与表头等高的 `scroll-padding`（表头 `h-10` 对应 `scroll-pt-10`），使吸附与滚动定位不会把行停在表头下方；表格卡片设最小高度（如 `min-h-44`），否则同页任务结果等面板会把滚动区压到只剩表头高度，首行被表头盖住、点击落到表头上。

列表区的直接包裹层必须带 `min-h-0`（`flex min-h-0 flex-1 flex-col`）。弹性项的自动最小高度等于内容高度，少了它，长列表会把底栏顶出窗口、页面整体不滚而列表内部也不滚；条目少或窗口高时不暴露，验证长列表要注入超过一页的数据。页面在 `ListTable`、`ListCards` 外面再包一层时，这一层同样要带上。

页面需要固定页头、内容区占满剩余高度并内部滚动时使用 `PageShell fill`；页头以下的滚动由页面内容自己管理。内容只有一个滚动区时可用 `fill="scroll"`。

可拖动排序用 Motion 14 的 `Reorder`（`Reorder.Group axis="y"` + `Reorder.Item`），不另引入 dnd-kit：`Reorder` 自带键盘重排（聚焦行后空格抓取、上下方向键移动、Home／End、空格放下、Escape 还原，子控件上的按键不会触发），外面包 `MotionConfig reducedMotion="user"`。只允许从手柄拖动：`Reorder.Item` 设 `dragListener={false}`，手柄在 `onPointerDown` 里调用 `useDragControls().start(event)`，名称与行菜单不触发拖动。`onReorder(newOrder)` 在拖动的每一步都会触发，保存要防抖（草稿先行、停顿后提交），菜单里的上移／下移／置顶立即提交；保存失败时丢弃草稿，回到宿主返回的顺序。行菜单同时是拖动的替代路径：Base UI 没有排序原语，设计规范也要求为拖放提供等效的其他操作。[顺序列表](../src/components/settings/speech-model-order.tsx)

`openSettings(section, returnFocusTo)` 记下的落点元素必须在离开设置页时仍然存在。入口位于会随导航关闭的弹层、菜单或浮层里时，传那个浮层的触发按钮（如 `audioDialogTrigger.current`、模型选择器的触发器），不传入口自身，否则退出设置后焦点落回页面主体。

关闭中的菜单在退场动画期间仍留在 DOM 里。测试按角色查找菜单项时要限定在它所属的菜单内（`getByRole("menu", { name }).getByRole("menuitem", …)`），否则会同时命中上一个菜单的同名项。

Lingui 的 ``t`…` `` 是宏：只有同一作用域里从 `useLingui()` 解构出的 `t` 才会在编译期改写并被 `pnpm i18n:extract` 提取，把 `t` 当参数传给其他函数时原样保留，提取不到也不报错。组件外的文案用 `msg({ message, comment })` 描述符并在渲染时 `t(descriptor, values)`；新增文案后核对提取输出的缺失计数，「缺失 0」而文案没进目录就是没提取到。见[教训](knowledge/lessons/lingui-macro-scope.md)。


## 本地开发

```bash
pnpm install                # 安装前端依赖
pnpm tauri dev              # 桌面应用开发模式
pnpm build                  # 前端类型检查与构建（TypeScript 7）
pnpm lint                   # Biome lint 与视觉边界检查
pnpm test                   # Vitest 前端单元及组件逻辑测试
pnpm exec playwright install chromium # 首次安装浏览器
pnpm test:browser           # Playwright Test；自动启动隔离夹具服务器
pnpm test:tailwind          # Tailwind 与视觉边界正反例
pnpm format                 # Biome 格式化写入
pnpm i18n:extract           # 提取/更新 Lingui 文案 catalog
cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test                  # 含 specta_export，刷新 src/lib/bindings.ts
```

前端测试按用途分层：`tests/unit/` 由 Vitest 运行，`e2e/` 按章节、助手、音色、设置、工作区和共享控件分组，由 Playwright Test 运行；`tests/helpers/` 提供合成数据和夹具，`tests/native/` 放需要已连接 Tauri 桌面宿主的检查。`pnpm test:browser` 自动启动夹具服务，默认使用 Playwright 安装的 Chromium，也支持 `BROWSER_EXECUTABLE`。浏览器测试使用合成宿主，不能代替真实 Tauri 原生验收；覆盖迁移记录见 `openspec/changes/archive/2026-11-19-migrate-frontend-tests/design.md`。全量浏览器回归出现失败时，先把失败用例放到未改动的提交上复跑并比较失败行，再区分为存量失败、负载敏感与回归，做法与案例见[全量浏览器回归失败的定性](knowledge/lessons/e2e-baseline-and-load-sensitivity.md)。

## 依赖选择

类型安全 IPC 由 tauri-specta 提供（`tauri-specta =2.0.0-rc.26`、`specta =2.0.0-rc.26`、`specta-typescript =0.0.13`，三者必须同源配套，见 `src-tauri/Cargo.toml` 注释）；错误处理用 Throw 模式，前端经 `src/lib/bindings.ts` 调用命令。国际化用 Lingui 6（`.po` 格式，源语言 zh）。路由用 TanStack Router（v1，vite 插件 `@tanstack/router-plugin`）。样式用 Tailwind CSS v4（`@tailwindcss/vite` 插件，`src/index.css` 引入）；界面组件采用 shadcn/ui `base-nova` 源码组件与 `@base-ui/react` 原语，具体组件随工作流添加。

前端 lint 与格式化用 **Biome**（`biome.json`），不用 ESLint：项目明确不引入 ESLint，而 Tailwind 类排序、冲突类合并与 v4 遗留类检测这三条规则 Biome 2.6 内置（`nursery` 组，oxlint 无对应规则）。Biome 作用域只覆盖 `src/` 与根配置文件，docs、openspec、`.agents` 与自动生成的 `bindings.ts` 不在格式化范围。其余为 Tauri 脚手架依赖（`tauri`、`tauri-plugin-opener`、`serde`、`serde_json` 及 React/Vite 前端工具链）。模型接入使用 Rig 与宿主 Tokio 运行时，持久化使用 SeaORM/SQLite，调度使用 Apalis；额外依赖按实际工作流引入；重启前的选择与验证记录见归档文档。

## IconMCP 图标

界面图标从 `@/components/icons` 按名称导入。新增图标时先复用现有组件，需要新形状时用 IconMCP 搜索并获取 16 单位线框 SVG，保留上游名称以便追溯。SVG 随前端打包，继承文字颜色并隐藏于辅助技术，纯图标控件在按钮或链接上提供无障碍名称。shadcn 4.23 的 CLI 会为 IconMCP 保留 `IconPlaceholder`，引入注册表组件时将占位符改为本地图标组件，并保留组件的 `className`、`data-slot` 和 `data-icon`。许可随前端产物发布。[图标模块](../src/components/icons.tsx) · [IconMCP 许可](../public/licenses/iconmcp.txt)

2026-12-02，Motion 14.14 的 `useReducedMotion` 在组件挂载时读取一次偏好。工作台面板箭头用项目的 `useMediaQuery` 订阅偏好变化。浏览器回归在同一工作台切换减少动态效果，检查箭头分别即时切换和恢复动画。[回归用例](../e2e/workspace/panel-toggle-motion.spec.mjs)

2026-12-09 为朗读设置与试听评价补了 `GripVerticalIcon`、`ThumbsUpIcon`、`ThumbsDownIcon`、`ArrowUpToLineIcon`。IconMCP 取回的 SVG 若带 `transform="rotate(…)"` 一类分组变换，要把变换烘进路径坐标后再交给 `renderIcon`。

## 音色搬运的模块边界

`src-tauri/src/voices.rs` 是独立于模型资源的音色域，私有 `library` 负责应用路径与基础库投影，`commands` 管系统选择器与 IPC 装配，`transfers` 管受控文件会话、单活动后台任务、取消与结果快照，`events` 定义应用语义 DTO。文件任务复用宿主运行时的 blocking 资源，不把 Registry/Rc 发进线程池，也不占用引擎 LocalSet。

TaleChime 的资产、私有存储事务、包编解码和传输编排分别变化；公开 `VoiceLibrary` 不要求模型注册表。已校验预览和提交计划字段私有，资产只读，来源使用结构化包索引与音色身份；宿主不解析 ZIP 或匹配错误字符串。IPC 仅导出应用类型、受控会话 ID、名称、度量、错误码和结果，不传录音字节或基础库内部路径。

前端 `use-voice-library` 查询真实资产；`use-voice-transfers` 先订阅再查询，用任务 ID/序号合并事件与快照，关闭结果后拒绝迟到快照重新插入。列表只持有搜索、多选及对话框草稿。预置示例详情和真实资产详情分开，真实资产不能使用示例重命名/移除覆盖。

这些边界对应抽象、封装、模块化、信息隐藏；不引入通用仓储 trait、额外 runtime 或整批跨目录事务。`bindings.ts` 只由测试导出；包括 debug 包在内的应用启动不写源码目录，不依赖开发工作目录。

## 平台窗口与标题栏

`DesktopShell` 保留工程标签与空白拖动区，右侧不再重复显示产品名。`window-controls.tsx` 只渲染 Windows 右侧最小化、最大化/还原、关闭按钮；macOS 保留左侧原生交通灯，Linux 继续使用系统窗口装饰。`use-desktop-window` 从宿主读取平台，从 Tauri 查询并订阅聚焦、大小、DPI 与全屏状态；浏览器不显示虚假的窗口按钮。

`tauri.macos.conf.json` 使用 Overlay、隐藏原生标题、保留 decorations 和交通灯位置；Windows 配置关闭 decorations。平台配置的 windows 数组会替换基础数组，必须保留完整窗口尺寸、最小尺寸、标题和 label，不能只写增量字段。主窗口保持 1360×900、最小 1024×680。

Windows 原生最大化命中测试由 MIT 许可的 `tauri-plugin-snap-layout =1.0.9` 负责，目标为 React 按钮 `window-maximize`。插件不绘制 header，也不要求 `withGlobalTauri`。其两个命令仅在 Windows 的 main 窗口能力中授权。窗口操作只新增 minimize、toggle-maximize、close、start-dragging 四项权限；不授予前端 destroy、exit、任意窗口创建或系统辅助功能权限。

`desktop_window.rs` 集中管理原生关闭与退出边界，`window-close-guard.tsx` 展示会话中未提交的新建信息和宿主当前模型下载/音色任务提示；确认后只能由宿主解除关闭拦截。macOS 预定义 Quit 直接执行 AppKit terminate:，因此默认菜单中的退出项替换为保留系统标题与 Cmd+Q 的受控菜单项。原生交通灯、Cmd+W、菜单退出和自绘关闭按钮共用相同确认，不绕过它强制销毁。工程标签关闭仍只关闭标签。

验证与平台限制见[标题栏验收记录](desktop-studio/window-header-validation.md)。

## 模型进度 Channel

模型资源订阅使用生成绑定 `subscribeModelResources(Channel<ModelResourceMessage>)`，不再广播 `model-resource-event`。Channel 首条消息为盘点快照，后续为带宿主任务 ID 和递增序号的更新。订阅在同一流锁内叠加盘点期间的并发更新、发送快照并登记；旧终态不遮盖后续磁盘盘点，旧任务或终态后的迟到更新不生效。前端按应用共享一个订阅与快照，页面离开不重复盘点；开发热替换显式取消订阅，WebView 重载由宿主回收其旧订阅，迟到注册同样取消。下载生命周期仍由引擎线程持有，订阅释放不取消下载。

TaleChime 下载回调通过 watch 槽保留最新文件进度，转发 future 与下载 future 同属一次 ensure，结束前补发最新值。宿主 `engine/progress.rs` 持续排空有界队列，按文件保留高水位，约每 100ms 发送最新聚合；EOF 立即补发，随后成功/失败终态立即进入 Channel。没有新下载字节时不伪造进度。前端使用浮点百分比，不等待整整 1% 才移动。

`openModelCache()` 由宿主读取当前生效的缓存配置、必要时创建目录，并调用 OpenerExt 的 open_path 在系统文件管理器中打开目录。前端没有路径参数，不新增任意路径打开权限。设置页和下载确认中的打开按钮复用同一组件。此操作只打开缓存目录，不更改位置或搬迁权重。

[情绪分类包](../crates/emotion/README.md)只定义固定清单、校验与推理。宿主的模型资源订阅包含文本分析，语音路由和音色筛选保持独立。下载准备由同一个引擎任务调度，调用方按文件传入共享 Hub 缓存的真实路径。

模型下载采用 TaleChime 默认 Auto：支持时优先 Xet，服务不支持或网络失败时回退 HTTP；两者共用有效范围断点、HF 缓存和最终校验。Xet 乱序块按真实偏移写入，不能把稀疏文件长度或压缩网络字节当作完成进度。源初始化/在途片段有界等待，全局排队和最终校验不按文件无增长判失败。宿主速率估算仍基于确认的文件字节，通过 Channel 输出；验证见[下载任务设计](desktop-studio/download-task-design.md)。hf-hub 由 TaleChime 固定 Git revision 消费，来源和 SDK 发布限制见其 `docs/knowledge/hf-hub-fork.md`。

暂停/继续、任务持久化与分片传输的职责和验收见[下载任务设计](desktop-studio/download-task-design.md)。宿主任务记录不得保存传输凭据或签名地址；暂停确认须等待传输 future 退出并检查断点保存结果。

## 音色创建与试听

`voices/studio.rs` 装配音色生产域；`types` 只定义应用语义，`tasks` 拥有有界任务、请求幂等键、全局序号及取消事实，`store` 拥有已校验候选和媒体租约，`execution` 仅在既有 engine 线程内装配推理，`preparation` 复用引擎下载日志与进度聚合，`commands` 负责原生选择器与薄 IPC，`media` 仅解析已发放音频身份并处理 Range。不引入通用仓储、额外 runtime 或兼容层。

TaleChime 的 `VoiceCandidate` 私有持有校验后的资产与参考音频，构造不写库；设计与录音复用它。`save_candidate` 提交，`install_candidate` 仅适配模型缓存，`Engine::load` 不调用下载准备。前端不能伪造已校验候选，也不能传入任意音频文件路径。`use-voice-studio` 先订阅再读快照，按宿主序号合并；任务结果关闭和候选释放分别处理。常驻播放器控制唯一音源，保留准确转写，停止后释放租约。

当前候选最多 8 个、单条 25 MiB、候选音频总量 200 MiB，短合成最多 500 字（取引擎更小限制）、30 秒/16 MiB PCM；任务最多一个执行加四个等待，最多保留 32 条记录。达到上限要求用户显式释放，不自动丢弃满意候选。未保存候选不跨重启承诺；正式资产和模型缓存分别由各自域拥有。

## 行内试听与独立波形播放器

[`AudioSeekBar`](../src/components/audio-seek-bar.tsx) 统一章节和行内试听的定位。使用项目的 Slider 并关闭弹簧过渡。拖动草稿优先于播放时钟，取消时回到实际位置。行内计时只订阅所属媒体，短录音保留小数并固定计时区宽度。波形图标随试听按钮切换状态，不在旁边重复展示。即使两个消息指向同一媒体，也只有发起播放的组件持有操作权。

`voices/studio/waveform.rs` 负责受控 WAV 的后台峰值摘要，`voice_audio_waveform` 返回应用 DTO 并在对应媒体上缓存结果，不接收路径。`src/lib/wave-cn.tsx` 是针对 WaveSurfer 8 的小型生命周期适配，`src/components/waves-cn/wave-player.tsx` 参考 waves-cn 的 UI 并适配 Base UI/Lingui；独立波形组件仅在专用播放器夹具挂载。`src/lib/voice-playback.ts` 集中拥有媒体元素、播放租约和切换请求序号，`VoicePlayerProvider` 只消费会话快照并渲染。停止、切换与卸载共用清理；迟到波形、播放错误及旧清理结果不能恢复旧试听或污染新会话，未确认释放的租约保留以供后续停止重试。`pnpm test:playback` 使用 Vitest 验证可控异步竞态，无需下载模型。

模型资源准备由引擎线程编排。`preparation.rs` 定义应用计划 DTO、准备目标和下载确认指纹，`resource_tasks.rs` 管持久化的资源准备日志，`resources.rs` 管请求与活动任务。计划预览与启动前复核使用同一套指纹计算，下载源、有效存储路径或命中情况变化均拒绝旧确认。暂停和取消先等待传输退出并检查断点，再以独立本地任务复核文件。复核期间保留任务键，避免在引擎请求循环中等待全量摘要读取。

`model_preparation_plan` 返回下载量、峰值额外空间、可用空间、缓存位置及不透明指纹，`prepare_model` 接收该指纹。下载、转换、校验、发布与取消中分别投影为应用状态；原始 SDK 类型、URL、令牌和可执行程序不进入绑定。原生准备使用协作取消并等待任务退出，普通下载保留现有断点取消。活动计数覆盖准备阶段，阻止冲突的音色任务、模型加载验证和设置修改。阶段快照与迟到事件过滤使用同一任务身份/序号，日志见 `resource-preparations.json` v1。

## 整书分章与诊断模块

`project/document.rs` 只负责内存工程及来源、UTF-8 范围和完整分区校验，不读取或写入便携文件。`project/{assets,store,edits,query,local,text,receipts}.rs` 分别拥有不可变来源、工程事务、编辑/撤销用例、元数据投影、IPC、正文分页和幂等回执。`project/{encoding,detection,partition}.rs` 负责严格解码、标题检测与纯目录分区，供工程编辑与导入共用。`novel_import/{selection,confirm}.rs` 冻结与确认导入，`novel_import/splitting/store.rs` 持有候选查询和写入。`ai/assistant/tools/splitting.rs` 在单个事务发布待审阅候选和工具结果。`ai/tasks.rs` 接入宿主作业，`ai/assistant.rs` 装配工程助手，`ai/ecs/` 接入 Rig ECS。工程工具位于 `ai/assistant/tools`。正式采用只有应用命令可执行，模型工具不具有采用权限。旧 `Recovery`、`novel_import/storage.rs`、`diagnostics/` 与 `project/commands.rs` 已删除，不提供旧文件打开/保存或兼容 facade。

共享助手编排位于 `components/assistant-ui/thread/agent-workspace.tsx`，任务索引由 `lib/ai/task-index.ts` 只读派生；`session-{messages,input}.tsx` 负责安全消息与普通输入，`agent-question-group.tsx` 使用官方 AG-UI runtime 整组提交文字回答，`agent-result.tsx` 仅查询领域状态并派发既有审阅入口，不拥有采用决定。根任务唯一承载整轮停止/重试；普通回复无专业任务时由 composer 承载停止，不建立旧交互兼容渲染器。`components/projects/split-proposal.tsx` 按宿主 kind/id 查询候选和实时状态，未知类型仅显示摘要，React 按普通文本转义。`lib/local-projects.tsx` 仅保留工程列表摘要和未提交表单，正文和完整目录由工程路由按 id 请求；列表不持有所有工程全文/章节。导入页面离开时释放未确认选择，不删除已提交来源。

`llm/{config,credentials,providers,transport,commands}.rs` 隔离非密钥配置、系统凭据、协议归一化、有界网络和 IPC。模型参数固定在连接租约中；错误不保留远程正文。前端只接应用 DTO，不接 Rig、graph-flow 或系统凭据实现类型。

锁定 Rig 0.47.1，沿用 Tokio 宿主 runtime。工程助手使用 Rig ECS 会话日志、子 agent 与上下文压缩插件。SQLite 适配按会话隔离日志及附件，复合键与日志长度 CAS 由同一条 SQL 维护。AG-UI 和 assistant-ui 经 Tauri IPC 接收宿主消息与领域事实。见[运行时替换设计](../openspec/changes/archive/2026-12-07-replace-assistant-with-rig-ecs/design.md)。


## 官方实践在本仓库的落点（2026-11-07）

| 参考 | 本仓库采用方式与边界 |
| --- | --- |
| [SeaORM Entity-first](https://www.sea-ql.org/SeaORM/docs/generate-entity/entity-first/) | `database/entity/*.rs` 定义实体，`database/schema.rs` 显式注册应用实体并创建初始结构；SQLite 不支持事后自动补外键，因此未知版本停止，不以 schema-sync 代替数据升级。查询在 `project/query.rs`、事务在实际用例中，不复制 Axum server 或独立 migration workspace。 |
| [Apalis handler / Data / Worker](https://github.com/apalis-dev/apalis/blob/main/apalis/README.md) | `RunJob` 仅带 run_id，`jobs/runtime.rs` 用普通 async handler 和 `Data<Arc<Runtime>>` 注入依赖，集中构造 WorkerBuilder，复用 Tauri runtime。应用执行状态由 CAS/owner/generation 保护；队列 ack 不证明业务成功，已开始的模型执行不应用自动整轮重试。锁定 1.0.0 源码和真实 SQLite Worker 测试为版本证据。 |
| [AG-UI](https://docs.ag-ui.com/introduction) | `lib/ai/agent.ts` 实现 Tauri AbstractAgent，直接向 assistant-ui AG-UI runtime 交付标准事件；宿主 `ai/protocol` 复用精确 `ag-ui = 1.0.0` 类型并关闭默认特性。runtime teardown 仅解绑，显式停止调用取消。恢复从 SQLite 重建完整边界，不重新请求模型。 |

这三项分别复用框架提供的实体、队列和前端传输扩展点，没有为每张表增加 repository trait，也没有复制一套分章专用 AI 历史。当前版本的行为仍由事务、恢复、协议和桌面验收测试证明，不能只凭示例结构判断完成。

## 章节分析的职责边界

快捷操作、工具和收听批次共用 [章节任务](../src-tauri/src/chapter_analysis/jobs.rs)。`jobs` 管理受理、排他、代次、取消与回执，`execution` 校验冻结输入并派发，`execution_agent` 管理阶段检查点和领域转换。模型调用期间不持有 SQLite 写事务。`publication` 在同一事务校验执行权、发布结果并保存回执。工具不拥有采用权限。

`chapter_analysis/agent_core` 只拥有草稿、源范围、身份和纯校验。`agent_runtime` 负责归属分析的领域 Hook 及脱敏事件，模型执行复用 `ai/ecs`。`observation` 只做进度、只读预审和诊断投影。`query` 只做工程标注查询。

抽象、封装、模块化和信息隐藏落在这些实际职责上；同时以KISS/YAGNI/DRY/SOLID检查是否有重复逻辑、无用抽象或跨层依赖，不为了形式增加trait、facade或框架。评测复用正式代码且只在测试目标编译；删除专用脚本时同步删除对应测试与过期导航，但保留可复用公开用例及当前机制。兼容性取消不等于删除用户数据或重写Git提交。

## 类型化JSON与现有库能力

固定业务结构使用Serde DTO，开放JSON仅留在外部协议、扩展上下文和确实异构的反馈边界。工具参数从同一类型解码并通过Schemars/Rig `args_schema`生成Schema；不要手写第二份字段表。运行时身份枚举与跨字段条件可追加，但宿主业务校验仍是权威。注意Rig会将Option变为可省略而非nullable，业务需要显式null的字段必须单独核对；缺失、null和空数组不得无意合并。

参数解码拒绝也是一次真实工具尝试，必须进入同一脱敏audit、失败计数和有限修复路径。不能让typed Tool在进入业务前拒绝参数，从而把后续修正统计为首次成功或绕过调用限额。类型化参数成功后直接交给命令执行，不重复序列化再解析。

SeaORM JSON列适用 `FromJsonQueryResult`，固定查询投影使用 `FromQueryResult`；保留必要SQLite JSON聚合，不为追求ORM形式加载全量正文。可覆盖JSON设置/任务日志通过 `atomic_json::save`使用同目录tempfile、写入上限、文件同步和原子替换；锁、版本CAS和凭据发布仍属业务层。原子替换已成功时，目录同步失败不能伪报成未保存；不可变来源继续使用自己的noclobber发布路径。

## 分章Agent的类型与事实边界

章节归属分析与分章的typed Tool共用 `ai/tool_input::Invocation`：保留原始参数与DTO解码Result，先核对已受理调用，再处理解码拒绝；不要在解码时抛出库错误而绕过预算与失败事实。原始调用身份不能用重新编码、补默认值后的JSON替代。共享输入/错误分类改变时必须纳入相应实现摘要。

`ai/assistant/tools/{arguments,adapter,read}.rs`分别拥有工程工具参数/Schema和命令、Rig装配与权限、无副作用的有界读取投影；分章纯试算、提案与原子发布由分章域负责；只读比较仅计算内容及摘要，最终提交才绑定原始准入参数和候选元数据。工具目录与执行都校验会话/冻结上下文；不能仅靠模型看不到工具防止越权。所有候选仍待人工采用，分章普通会话不照搬章节归属分析专属的32/3防空转约束。

流式和非流式Agent使用 `ai/failure`的同一安全分类；关闭内容遥测，流等待阶段也响应CancellationToken。工具的生命周期由 Rig 管理，宿主作业在本地工具退出后发布取消终态。

## 工程助手与专业任务

工程助手解释自由输入，直接使用分章、归属、选角和收听工具。固定的章节列表由宿主限并发处理。需要独立判断时可委派受限子任务。每个工具效果使用自己的稳定调用身份，受理后在任务局部传递，避免并发时按工具名或参数推断归属。

助手发起的分析同时校验父运行租约和分析任务代次，父子和嵌套分析共用根运行的模型请求槽。收听批次按需补分析，独立排队和计量，不创建会话。两种来源的进度和取消均按真实归属处理。详见[工程助手与章节任务](knowledge/decisions/assistant-chapter-jobs.md)。


## Agent 执行骨架

1. 任务进入执行前冻结来源、修订和用户指令。助手使用工作区上下文与触发消息，分章使用 run 上的修订与来源摘要，归属和选角使用各自领域输入。
2. 宿主以普通 Rust 组织确定性阶段。需要模型决策的阶段使用 Rig 循环，入口统一为 `execute`，独立输入构建使用 `freeze`，领域恢复入口使用 `resume`。
3. 归属窗口和选角审批按领域需要持久化。工具副作用与结果引用由领域事务原子提交。
4. 执行成功后由宿主检查待答复中断。有中断则 run 为 `waiting_for_input`，对应 invocation 为 `suspended`。否则 run 为 `succeeded`，领域候选可继续待审阅。
5. 订阅重连只读持久事实，队列重投保持执行身份，由领取 CAS 去重。人工决定按中断身份消费并继续原任务，显式重试建立关联原执行的新 run，复用冻结输入与已确认事实，禁止盲目重放结果不明的远程请求。
6. 工程助手的工具和用量由 `ai/hook` 跟踪。归属分析的模型请求按分析任务计量，分析和预审按阶段记录。选角在任务入口记录一次冻结输入，审批记录工具回执后挂起，最终建议在领域事务中发布。新增差异需在变更设计的对齐审计中说明。

归属窗口用 `WINDOW_VERSION` 管理恢复兼容。改变分析或预审语义、工具契约、提示词或持久产物形状时，检查并递增该版本。执行器仍校验来源、窗口计划、冻结角色、别名及配置。窗口内去重由内存草稿负责，恢复只采纳完整分析和预审结果。

### Rig 原生接口

工程助手与分章按作用域使用 Rig `ToolServer`。选角通过 `args_schema` 从类型生成工具契约，审批中断和成功工具回执同事务写入。共享 Hook 用 `ToolOutput::as_json` 消费结构化工具回执，通过 `AgentHook::observes` 订阅模型与工具 effect，非法工具调用由专用 hook 处理。测试工具循环时可使用 Rig 的 `MockCompletionModel` 驱动实际工具和数据库，HTTP/SSE 夹具继续验证适配器的传输协议。合成样本可用测试依赖 `rig-cassette` 做带请求核对的回放。模型收到的修复反馈应保留字段位置与可操作示例，运行预算和人工决定按领域契约处理。[Rig Hooks](https://www.rig.rs/docs/concepts/hooks) · [Rig Tools](https://www.rig.rs/docs/concepts/tools) · [Rig Testing](https://www.rig.rs/docs/concepts/testing)

## 已确认任务的确定性继续

分章、归属和选角的工具回复复用已提交的候选或结果引用。收听工具返回宿主已受理的批次，实际进度从批次查询。选择工具及后续回答由工程助手处理，审批和人工采用由宿主校验。批量试算返回有界摘要。

评测计量hook须先于可能停止链路的领域hook观察响应，保留被拒响应已返回的真实usage。全任务总量存在未知时保持未知，同时累计逐请求已知成本，不能把部分失败任务的已知费用归零。对照以预先冻结的程序/实现身份校验响应；输入摘要须独立从冻结正文、请求与规范人工修正计算，不能只相信首组自报。requestCount与逐请求列表须完整一致，缺失计量不得当零或以旧聚合字段回退；缺失身份不得通过可比性门禁。快照编码和原子写盘在既有blocking worker执行，释放状态锁后等待落盘确认。相关回归及真实结果见[任务效率验证](desktop-studio/task-efficiency-validation.md)。

## 跨资源提交与运行配置（2026-11-10）

需要协调数据库引用与文件库删除的用例，在最终检查到资源移除之间与引用发布共用互斥边界。用户确认弹窗不持锁，确认后重新检查引用；SQLite 事务本身不能保护另一存储域的删除。磁盘目录预读放在 blocking worker 且先于写事务，进入事务后仍核对租约、目标与修订。该进程内边界不代替读取时检测外部文件缺失。

按运行的模型参数既要进入任务元数据，也必须进入实际客户端的请求默认值；不能仅在某个专业任务的显式 options 中接线。配置拒绝须经过执行收尾以释放名额。Retry 读取原运行配置，配置解析和请求准入共用同一权威来源；用户发出新消息的 Continue 与恢复原在途调用区分。实例与回归入口见[声音绑定及配置审查](knowledge/decisions/voice-binding-review.md)。

资源 SDK 的“只读”目录 API 也可能申请非等待文件锁。宿主并行消费者应共享读取协调，并在 blocking worker 执行磁盘扫描；不能因只读而假定调用可重入。验证须含真实资产以及多线程读取，空目录冒烟不足以覆盖该竞争。实例见[声音绑定真实验收](desktop-studio/voice-binding-acceptance-2026-11-10.md)。

后台队列消费器必须处理退出结果并有恢复路径；持久 Worker 身份不能跨宿主实例复用，以免有效注册阻塞快速重启。基础设施重建继续受领域领取与提交栅栏约束，不能作为自动重发已开始模型请求的理由。案例见[AI 消费器恢复](knowledge/lessons/ai-consumer-recovery.md)。

## 界面命令回执与草稿

带幂等身份的界面修改应区分提交结果与随后读取结果：收到宿主回执后采用其修订，读取失败不能将成功修改表现为失败。结果未知时保留原操作身份、期望修订及参数重放，不用新身份盲目重建操作；只读旧快照不能覆盖较新修订。需要跨选项保留的失败草稿由工作区拥有，不能绑定到临时详情组件的挂载寿命。证据见[章节直接编辑审查](../openspec/changes/archive/2026-11-19-simplify-chapter-workflow/review.md)。

## 真实桌面调试

界面与制作流程验收优先使用 [Tauri MCP 调试桥](desktop-studio/desktop-mcp.md)，直接操作真实 WebView 和宿主。模拟浏览器状态不能代替桌面验收。

## 界面组件选型

新增或重构交互前先检查 `src/components/ui/` 与已安装组件库，优先复用现有 shadcn/Base UI 组件；缺少能力时比较成熟方案并记录许可、维护和平台约束。自定义交互须说明现有组件无法满足的具体需求，并验证键盘、焦点、状态及亮暗主题。复杂布局动效优先评估 Motion，尊重减少动态效果，不能让动画承担业务状态正确性；具体取舍和真实桌面证据见[制作体验设计](desktop-studio/production-experience-design.md)。

已经完成、但被操作对象已离开当前视图的操作（如删除后返回列表），用 `src/components/ui/toast.tsx` 导出的 `toast.add` 给出顶部短暂提示。`Toaster` 只在根路由挂载一次，不新增第二套 toast 实现。触发控件仍在原位的成功继续就地确认，失败和待处理状态在所属区域持续显示，不走 toast；适用条件见[桌面反馈贴近操作](knowledge/decisions/localized-feedback.md)。

调用约定：

- `src/lib` 与 `src/hooks` 不能引用 `@/components/ui/toast`（分层检查会拦），由持有界面的组件在操作成功后调用。
- 回执只在操作成功后发出；失败、取消或结果待核对由所属区域就地说明，不提示。
- 提示节点带 `role="dialog"`。测试里按 `dialog` 角色加名称子串查找弹窗会连带命中提示，名称用精确匹配或限定容器。
- `AlertDialog` 与 `Dialog` 的包装层都会在打开期间挂独占快捷键作用域，新增弹窗不必再各自处理。
- 触发控件会随对象消失时，在移除前用 `src/lib/focus-neighbor.ts` 记下它的位置，成功后调用返回的函数安放焦点；列表已有固定落点的不用。

## 设计 skill 的职责

UI/UX 设计、审计与打磨以项目内 `impeccable` 为主；`shadcn` 负责已有组件与 Base UI 接法，React、国际化、Tauri 专项 skill 按实现问题配合。产品事实与约束以 `AGENTS.md`、品牌文档和当前源码为准。2026-11-13 清理重复或偏营销素材的 `banner-design`、`brand`、`design`、`design-system`、`slides`、`ui-styling`、`ui-ux-pro-max`；不修改机器全局 skill。Impeccable 的平台二进制由启动器按版本下载，不入库，项目 hook 保留。


## AG-UI 执行边界（2026-11-17）

宿主 `ai/protocol/transcript` 投影有序消息快照，`ai/protocol` 投影运行生命周期，`ai/stream` 负责有界交付，`ai/interrupts` 持久化回答。`agent_*` 为唯一 agent IPC。父任务、子任务和只读预审各自持有独立的 Output 与 ToolDispatch 身份，领域结果经各自事务发布。取消先记录 cancelling，等待本地任务退出后收尾。重连和 StrictMode 卸载只解除订阅。工程助手重启时按持久检查点续跑，可重新请求尚未完成的模型轮。工具执行沿用持久回执，数据库错误按实际原因处理。

[`ai/tasks.rs`](../src-tauri/src/ai/tasks.rs) 将本次运行的工程上下文加载一次，分派和助手执行共用该输入，持久化写入仍在事务内复核租约。Rig 会话从租约取得会话和运行身份，区分工程对话、手动压缩和章节讨论。手动压缩只处理会话日志，保留模型请求计量，不创建助手回复或注册业务工具。

Rig 阶段间先写入有序转录，后续工具在各自事务写入调用事实。恢复时 Rig 日志续跑，已提交的转录从 SQLite 原序读取。运行终态与未结束的子任务一起提交，AG-UI 子任务生命周期在根运行边界关闭。规格与回放验证见[活动时间线](../openspec/changes/archive/2026-12-03-refactor-assistant-activity-timeline/design.md)。

工作台通过 `agent_start` 提交本轮用户文本、回答、重试或压缩。系统指令、工具事实和已加载的会话历史由宿主掌握。宿主仍校验来源、修订、配置、租约、幂等和人工采用。章节批处理和助手工具继续调用宿主内部分析入口。AG-UI runId 是不透明字符串，不能假定官方 runtime 使用 UUID。runtime append 是不等待受理的 API，产品发送流程通过 DesktopAgent.submit 等待受理结果后才清空对应会话草稿，迟到失败/核对结果不得污染新会话。

## 朗读模型的自动选择顺序（2026-12-09）

自动选择朗读模型的顺序只有一处事实：`app_state::speech`（`app-state.json` 的 `speech.modelPriority` 和 `speech.preference`）。`tts_routing::policy::model_priority` 在每次排序时读取，不做缓存；`voice_binding::pool::CastingPool::ranker` 把手动位次放在质量档位、设备代价和耗时之前，未列入的模型位次为 `u32::MAX`，按系统顺序跟在后面，之后才就绪的排在末尾。首次准备推荐（`rank_recommendations`）与设置里的顺序视图（`speech_rows`）共用 `priority_rank`。顺序和偏好都经 `speech_model_order_save` 分别保存，传 `order: []` 恢复顺序，传 `order: null` 和 `preference` 仅调整偏好，成功后发 `tts-preferences-changed`，前端据此重读；读取用 `speech_model_order`，只传书籍语言。

某个模型是否参与自动选择（资源就绪、设备可用、语言适用、内存足够）由宿主判定，界面只展示宿主给出的 `blockers` 与依据字段，不自行推断。`ReadyModel` 是给策略层看的就绪模型摘要（尝试位次、是否可用、设备、验证情况、起播耗时），策略层不直接访问 `CastingPool` 的私有字段。规格与取舍见 [personalize-tts-routing](../openspec/changes/personalize-tts-routing/design.md)。

## OpenSpec 归档与规格同步（2026-12-07）

主规格只包含已归档变更的增量，任务全部勾选的变更在归档前不更新主规格。归档时先按能力排出主规格与各变更增量的时间线，再决定每条是并入、替换还是三方合并。MODIFIED 块携带整条要求，主规格已有更新版本时不得整体覆盖；主规格前进后，仍在活动的旧变更要把 MODIFIED 块补齐为主规格当前内容加自己的场景，否则严格校验失败。移动目录后改写库内引用与归档目录内部的相对链接，并用链接检查对比前后的断链集合。步骤、案例与当前未处理清单见[归档规格层叠](knowledge/lessons/openspec-archive-spec-layering.md)。
