# 官方音色验收

## 2026-12-21 官方来源与回执回归

- [本地包测试](../../../src-tauri/src/voices/official/tests/local.rs)在离线重启后加入一条指纹不匹配的目录记录。完整目录返回错误，音色库和选角仍保留已核验的正常录音。
- [回执测试](../../../tests/unit/voice-import-outcome.test.mjs)覆盖乱序与重复完成事件。浏览器使用模拟宿主验证导入、导出和视图切换，未覆盖原生文件选择器与读屏。

## 2026-12-21 导入结果与许可说明减负

用户按截图评审拍板（任务 11.1–11.6）：成功回执不进内容区，许可说明改为悬停展示，另统一任务区落位、关闭结果不重读目录、全部安装后不逐行标注。本轮只改前端，宿主命令与任务状态不变。macOS 原生窗口、WebKit 截图、读屏与 Windows／Linux 未验，已并入[统一验收清单](../../../docs/knowledge/plans/native-acceptance-checklist.md)。

| 范围 | 已取得的证据 | 未覆盖 |
| --- | --- | --- |
| 全部成功 | `e2e/voices/official-voices.spec.mjs`：提交导入后页面内没有记录、逐项入口与关闭按钮，顶部提示写「已导入 2 个音色」；目录重读后工具栏没有被重挂。首次读取即存在的成功记录不显示，也不补提示 | 离开音色中心期间完成的导入同样不补提示，属既定取舍，未单独回归 |
| 部分未完成 | 同文件：检查记录在提交时收起，页面只留一条导入记录；汇总为「新导入 1 · 失败 1」，没有零值项；逐项入口保持内容宽度，对话框内可读到「海潮 · 失败」；关闭后搜索框仍是原元素 | — |
| 判定与计数 | `tests/unit/voice-import-outcome.test.mjs` 3 项：全部成功、含失败、含未执行 | — |
| 说明图标 | 同文件在 380 宽中文亮色与 720 宽英文暗色：入口只有一枚图标按钮，悬停展开、移开关闭，回车展开、Escape 关闭，搜索筛选不改变它是否存在；下载确认里完整条款仍只出现一次 | 触控，真实读屏 |
| 相邻流程 | 定向 Chromium 回归 9 个 spec 共 26 项通过，含 `official-voices` 全部 9 项，以及 `voice-import`、`voice-delete-focus`、`audition-form`、`audition-recovery`、`casting-preparation`、`design-preparation-recovery` 与 `chapters/directory-inspectors` | 全量浏览器回归未跑 |
| 静态检查 | `pnpm lint`、`tsc`、`pnpm build`（含 Lingui 目录编译）通过；`pnpm test` 37 文件 184 项 | — |
| 截图 | Chromium：1360 宽中文亮色（部分未完成、悬停说明、全部成功的提示），1024 宽（「我的音色」的部分结果、英文亮色悬停说明），720 宽英文暗色与 380 宽中文亮色的悬停说明。图标 28×28、浮层 320 宽，四档宽度均无横向溢出，浮层不出视口 | WebKit |

## 2026-12-20 本地导入与在线安装共用核验

[离线多选验收](../../../docs/desktop-studio/voice-center-validation.md#离线原包导入)使用 22 个真实原包，检查通过后重启复用，无重复下载。受信来源只由宿主判定。浏览器覆盖整组、混合和个人文件，宿主覆盖取消、落盘失败、恢复和选角。下文早期试样和未发布状态按当日记录保留，当前目录以[首期核验](first-edition.md)为准。

2026-12-20 [首期 22 声核验](first-edition.md)记录分批交付、技术疑点与授权范围。其下为前期试验记录。双人独立评级与完整 32 声属于另外的扩展目标。

## 2026-12-19 阶段验收

本轮以 macOS Apple Silicon 开发环境为准。代码测试、引擎实测、浏览器夹具和人工听审分别记录。

| 范围 | 已取得的证据 | 未覆盖 |
|---|---|---|
| 中文选角 | [推荐规则](routing-validation.md)及 Rust 测试覆盖优先级、人工反馈、修订、语言、性别、占用与明确点名。AI 仍能访问完整冻结目录，每个目标另给最多 4 个库音色和 6 个预置索引 | 真实 LLM 采纳率与正式目录联调 |
| 真实声音 | [四模型预置对照](benchmark.md)和[原创四声筛选](pilot-screening.md)。26 条参考、104 条 Qwen Base 克隆、104 条 VoxCPM 克隆、72 条宿主录音和 20 条预置均完成本机回读 | 独立人工逐字听审、同组辨识、双人评分、素材再分发及克隆授权 |
| 本轮初选 | [32 个位置的匿名选声](candidate-round.md)覆盖六组共 194 条参考、1,552 条克隆。ZIP 复验和两种浏览器离线逐条解码通过，71 条重点复听 | 候选偏好、逐声评分、身份辨识与正式准入 |
| 制作 | [打包及匿名复验](production.md) 9 项测试通过，32 段合成信号仅作测试。另有两组各四个真实私有试样经临时库导入复验 | 四声正式样包、32 声定稿、可信发行提交与正式包匿名回下载 |
| 章节 | [预置章节、六个宿主工程和 macOS 原生窗口](../../../docs/desktop-studio/chapter-audio-validation.md)已验证临时库试样、重启恢复与连续播放 | 正式四声包的桌面两章、系统重启、Windows、CUDA 克隆 |
| 音色中心 | [隔离目录与安装](official.md)验证校验失败、冲突、取消、安装映射恢复。本机无已签发目录时默认不联网 | 真实网络中断、跨版本撤回、正式包大批量安装和原生文件选择器 |

## 复验入口

- 在 src-tauri 运行 `cargo fmt --all --check`、`cargo test --lib`、`cargo test --test specta_export --test voice_models`、`cargo clippy --all-targets -- -D warnings` 与 `RUSTDOCFLAGS="-D warnings" cargo doc --no-deps`。真实预置用例需设置 CASTGLEAN_HUB_CACHE，另传 `--ignored` 和具体用例名。
- 仓库根目录运行 `pnpm test`、`pnpm exec tsc --noEmit`、`pnpm i18n:extract`，以及 `pnpm exec playwright test e2e/voices/official-voices.spec.mjs e2e/voices/library-clone-route.spec.mjs e2e/voices/voice-import-form.spec.mjs e2e/voices/voice-import.spec.mjs e2e/settings/speech-settings.spec.mjs`。
- 运行 `python3 -B -m unittest discover -s tools/voice-benchmark`。制作工具的独立构建与测试命令见制作说明。
- 变更与 auto-cast-voices-by-gender、refine-chapter-audio-workbench 均通过 OpenSpec 严格校验。工作台变更仍需先建立 chapter-audio-editing 上游主规格再归档，顺序见[设计](design.md)。

## 初次验证

Rust 库 674 项通过，常规运行跳过 22 项，另从跳过项中显式执行两个预置真实模型用例，均通过。Rust 格式、Clippy、rustdoc、Specta 导出及 TypeScript 检查通过。前端单元 171 项、上述浏览器测试 20 项通过，14 个改动相关文件通过 Biome，英文缺译数为 0。已核对亮暗、中英文与窄窗。浏览器换页时夹具出现 Tauri 回调已失效的警告，断言均通过。未对原生窗口作相同声明。

## 角色候选、联合准备与个人音色

- 待安装项只在宿主读取建议时补充，过期建议不补充。每目标最多 3 个，按旁白或角色、已确认配音性别、点名与特征匹配，排除已装项。冻结库保持原有索引与引用检查。浏览器夹具验证试听仅传声音 ID。
- 联合准备在角色中心按目标选择，按后端和型号、官方 ID 分别去重。两个角色共用一个模型和两个包的夹具合计 1.13 MB，确认后进入导入预览，放弃时无绑定、采用或导入写入。资源测试覆盖共享下载取消、人工换绑、部分成功后重算和克隆能力丢失。成功导入后刷新本机库，仍需手动选用或重新推荐并采用。
- 个人授权依附本机进程的资产 ID 与指纹。仅授权时校验可读取的参考和逐字稿，用户可指定男声、女声或未标性别。中文自动选角仅纳入本机兼容且已准备的克隆模型。自动写入前在绑定锁内重读涉及的库候选。关闭权限不删除手选及既有绑定。
- 本轮前端单元使用 `pnpm exec vitest run --testTimeout=120000 --maxWorkers=3`，34 个文件 176 项通过。首次运行有四项超时，另发现一处原生标签，已替换为 FieldLabel。英文 2,870 条，缺译 0。
- 分发工具在隔离临时目录完成四声至 32 声的本地演练，验证内部字段拒绝、重复参考拒绝、逐包与整组导入、新版损坏后按原摘要重读旧版。使用合成测试信号和虚构评分，未发起网络请求，不计作正式快照或匿名分发验收。
- 本轮 Rust 库 677 项通过，22 项忽略。cargo fmt、Clippy（拒绝警告）和 rustdoc 检查通过。纯库音色写库测试核对同一参考跨两个模型只算一声，旁白和代读均保存相同路由。授权测试核对默认关闭、允许、拒绝过期指纹与撤销。Specta、TypeScript、10 个相关文件的 Biome 检查通过。
- Playwright 运行 `assistant/casting-inline` 和 `voices/{casting-preparation,personal-casting,library-clone-route,official-voices,voice-import,voice-import-form}` 共 35 项。首次通过 33 项，修正模拟目录与选择项的型号不一致、过期音频应释放且不可开始播放的断言后，两项定向复跑通过。均为浏览器夹具，不代表真实下载或两章验收。

5.4 先行验证见[四声跨进程试跑](benchmark.md)。两个独立引擎进程共生成 8 段。听评和试跑工具的 4 项 Python 测试通过。尚缺正式样包和桌面端到端证据。

## 5.4 宿主两章补测

2026-12-19 在 macOS M4 Pro 上完成[四个库音色跨章试跑](../../../docs/desktop-studio/chapter-audio-validation.md)。宿主使用应用音色库统一预检与实际合成，修复章节读取引擎子目录的问题。自动分配和手动预检共用 Qwen 的 1 至 15 秒参考时长限制。Rust 库 678 项通过，23 项忽略，另显式执行其中的真实四声两章用例并通过。Rust 格式、Clippy（拒绝警告）、rustdoc 及 OpenSpec 严格验证通过。正文摘要、写入时复核、实际推理、采用、关闭重开数据库和历史媒体恢复均已覆盖。

早期仅做手工预置绑定时，5.4 尚未完成。后续结果见下节。

## 5.4 四声试样验收结果

[三轮干净工程对照](pilot-screening.md)通过。两套设计用相同参考脚本和种子，Qwen Base 实际克隆。6 个工程导入后核对候选首项和自动绑定，实际生成 24 条试听和 48 段两章录音。每个工程第二章在新进程重新预检并生成，第一章媒体 ID 和字节均不变。当时先回读 202 条，标出 7 条重点。后续加上 104 条 VoxCPM 克隆与 20 条预置，完整结果见下节。

离线 Chromium 实测主批匿名页和回读页，覆盖 375、720、1100 像素、亮暗主题、互斥播放、音量匹配与速度、筛选和轮次切换。盲听页导出未完成草稿后可恢复，批次不匹配时拒绝，自动测试数据没有计入评分。

## 扩充对照和原生窗口复验

- [完整回读](pilot-screening.md)用时约 119.16 秒。326 条不同 WAV 中 203 条归一化后匹配，111 条仅见已列明的同音差异，12 条需重点复听。56 条数字人名的时间及车次均匹配。104 对同稿共 4 对重点。没有将机器回读或生成速度写入人工听评。
- [独立听评](pilot-screening.md)使用不含来源的首页、5 批盲听和 1 批混排。每人完成 6 个批次，首页可核验后合并导出。制作端接受两份个人合并记录或 12 份分批记录，拒绝缺项、混用或同一评审重复提交。离线 Chromium 与 WebKit 均实测 6 份草稿往返、拒绝重复批次与错误评审、48 条混排素材和 3 种视口。制作者另有含来源的两章与 72 条同稿及参考试样试听页。WebKit 无头实例的鼠标事件坐标偏离窗口，改用键盘切换并核对选中状态。没有据此认定 Safari 鼠标交互或人工听评通过。
- [原生两章](../../../docs/desktop-studio/chapter-audio-validation.md)使用独立测试库。在 v2 试样上第一次应用重启复现旧旁白误报缺声。修复后临时许可保持关闭，速度优先只改变新试听，重试第二章保留三份 Qwen Base 绑定。两章全部 8 段顺序播放，当次 10 份原生录音另作回读，不并入 326 条。未在真实用户工程上操作。
- [制作与分发演练](production.md)覆盖同一资产版本重发的字节复用、32 条合成信号及本机匿名下载校验。当时尚无公开快照，32 个位置均有候选。2026-12-20 发布的[首期 22 声](first-edition.md#公开交付)已完成匿名复验和 [macOS 调试包安装](first-edition.md#桌面接入)。2.3 仍待两位独立听评者，正式制作与发布继续要求逐声核清授权。7.1 仍缺正式包首次安装、物理断网、历史工程与跨平台真机验收。

## 单一 v3 参考与最终复验

按 `add-official-voice-packs` 的 5 份增量规格核对。规划文件齐全，变更仍在实施中。

| 维度 | 本轮结论 |
| --- | --- |
| 完整性 | [任务](tasks.md)完成 24/32。10 条新增、1 条修改，没有删除或重命名。 |
| 正确性 | 11 条需求均能定位实现，逐项核对 51 个场景。实际音色内容、真实网络和设备验收范围见下表与未完成项。 |
| 一致性 | 单一 v3 参考身份贯穿制作、分发、选角和生成。下载、安装对账、推荐和绑定各自有独立入口。客户端公开目录保持关闭。 |

[模型与音色分发](production.md#公开目录与权限)分开验证。整理模型仓库后，宿主盘点 11 个朗读模型，原先就绪的 6 个仍然就绪。8 份真实试样草稿的参考各自匹配唯一的候选和逐字稿，均因逐声凭据未填而被制作检查拦下。测试目录中调整性别、年龄感、用途或文件路径再重算摘要，匿名工具都只取一次目录便拒绝。

已核对[音色仓库首批说明](production.md#公开目录与权限)的固定提交、公开状态与两个文件的实际字节。缺少目录时不创建输出。6.6 另在回环服务和宿主完成分组演练。旧包残留、重复路径、未声明材料及身份错误在获取成员前拒绝，错组和目录链接不能导入。两组 8 个 v3 私有试样在临时目录重制后，录音与参考指纹均和原件一致。

### 需求、实现与证据

下表中 Rust 宿主文件相对 `src-tauri/src`，SDK 文件相对 TaleChime 的 `crates/talechime-core`。场景数表示核对范围，不代表真机测试次数。

| 需求 | 场景数 | 实现及检查 |
| --- | ---: | --- |
| 生成前检查 | 9 | `chapter_audio/plan/preflight.rs:169` 和 `chapter_audio/plan.rs:462–637` 校验来源、归属、绑定、设备和资源。`chapter_audio/plan_test.rs:425,1177` 覆盖组合缺失、混合预置与参考。 |
| 库音色试听与制作一致 | 2 | `voice_binding/selection.rs:129–264` 固定采用组合，`chapter_audio/reuse.rs:51–92` 限定复用范围。[章节验收](../../../docs/desktop-studio/chapter-audio-validation.md)覆盖局部重做、历史回听及跨进程复用。 |
| 角色候选与资源准备 | 7 | `voice_binding/suggest/shortlist.rs:15–165`、`voice_binding/suggest/draft.rs:244–283,422–470`、`voice_binding/catalog.rs:79–105,145–219` 和 `voice_binding/comparison/freeze.rs:65–153` 核对占用、去重、冻结及采用。[联合准备测试](../../../tests/unit/casting-preparation.test.mjs)覆盖下载确认、取消和并发换绑。 |
| 就绪库音色参与自动分配 | 7 | `voices/casting.rs:33–122` 统一投影权限和兼容条件，`voice_binding/assign.rs:119–257` 按声音分配。`voice_binding/store_test.rs:125,642,859` 验证纯库工程、修订保护和持久化。 |
| 中文朗读偏好与实测组合 | 9 | `tts_routing/preference.rs:32–86`、`tts_routing/policy.rs:269,832` 和 `tts_routing/cloning.rs:26–208` 区分证据、资源和手选。[推荐验收](routing-validation.md)区分真实 Metal、构造的低内存条件及未评测路径。 |
| 中文音色制作与准入 | 4 | `tools/official-voices/production.py:57–173` 检查候选录音、逐字稿、制作表画像、许可、听评和克隆用途。`tools/voice-benchmark/test_listening_set.py:32–77` 核对两种交付形式、独立评审和漏项。真实音色仍在试验阶段。 |
| 可核验的官方快照 | 3 | [分组路径](../../../tools/official-voices/layout.py)、[匿名复验](../../../tools/official-voices/mirror.py)、`voices/official/catalog.rs:101–197` 和 `voices/official/download.rs:59–182` 核对来源、完整清单、分组、摘要及本机路径。[分发记录](production.md#公开目录与权限)区分公开仓库复核与测试信号演练。 |
| 版本更新与撤回 | 4 | `tools/official-voices/voices.py:105–193` 与 `voices/official/installation.rs:54–180` 分离发行和本机身份。`voices/official/tests/rehearsal.rs:80` 演练 4 → 32 → 4，回退保留 32 份本机资产。 |
| 单一参考身份与发行边界 | 2 | SDK `src/voices/asset.rs:96–158,178–191` 区分参考指纹和资产摘要。`tests/voice_transfer.rs:122–233,281–320` 验证改说明、重导出、替换录音、旧格式拒绝。 |
| 官方音色浏览和试听 | 2 | [官方列表](../../../src/components/voices/official-voices.tsx)与[浏览器夹具](../../../e2e/voices/official-voices.spec.mjs)覆盖独立试听、离线提示及重试。 |
| 单个和整组安装 | 2 | `voices/official.rs:105–144` 和 `voices/official/tests.rs:87–272` 核对部分导入、冲突新 ID 和重启对账。取消只中断当前准备，已安装项保留。 |

### 已复现并修复

同一录音的三个副本曾占据四个库音色推荐位中的前三个。同 ID、同名更换录音后，原目录摘要也没有变化。宿主现在按用户点名、占用和匹配度排序后再去重。冻结指纹仅在本机核对，选角请求不含指纹。改说明或改名不影响采用。替换参考后，原候选不能用于新对照或采用，其他候选仍可使用。[角色窗口测试](../../../e2e/voices/casting-preparation.spec.mjs)还检查了失效候选、历史试听和分角色的剔除提示。

另用[本机预置目录](routing-validation.md#2026-12-19-真实预置目录与角色画像)核对 19 个独立场景。`voice_binding/tags.rs:13` 为候选与自动分配提供同一份已核对修订的公开描述。补齐内置角色画像后，8 个场景的首选变化，手动指定、已占用、未就绪和默认模型顺序均符合预期。未调用在线模型。

- CastGlean 宿主库 699 项通过，24 项默认忽略。Specta 和模型注册各 1 项通过，2 项真实推理默认忽略。TaleChime 四个相关包的单元与集成测试 310 项通过，8 项忽略，另有 1 项文档测试通过。子进程复跑不重复计数。两仓相关 Rust 格式、Clippy、rustdoc 和文档测试通过。制作工具含宿主联合演练 9 项，试验工具 36 项通过。
- TypeScript、Biome、前端依赖和视觉边界检查通过。Vitest 176 项，Playwright 83 项通过，覆盖工程助手选角、角色中心、章节选声、音色和朗读设置。中英文 2,877 条有效文案，英文缺译 0。Vite 生产构建通过，仍有大分块、中文目录混用动态与静态导入、构建插件耗时提示。
- [六个隔离工程](pilot-screening.md)另外显式执行真实两章用例。最终宿主的 24 条试听、48 个章节单元与 12 份连听文件和重构前逐字节相同。按素材摘要复查七批 326 条 SenseVoice 记录和六批听评材料，未对相同字节重复识别。12 条仍需重点复听。
- [macOS 原生窗口](../../../docs/desktop-studio/voice-center-validation.md)在本次 AI 候选去重前用 v3 验证八声导入、默认 Qwen Base、编辑说明、重启及原组合合成。另用空模型和空音色库回放已采用的两章，再次生成被预检阻止，未触发下载。原生播放为静音事件验证，未据此给出听感分数或线上模型采纳率。

### 2026-12-19 全量目标的八项未完成工作

- [制作任务](tasks.md) 的 1.3 需要两位评审完成四模型预置听评。[制作任务](tasks.md) 的 2.3 还需分别提交克隆对照与混排辨识，核实重点片段并逐声确定合格组合。两人各自完成同一套六批即可同时提供两项资料。
- [任务 6.7 与 6.8](tasks.md)已备齐匿名候选并验证交付。6.1 至 6.3 仍需逐声选择、核对准入资料、评审兼容矩阵和跨组去重，得到 32 个已核验身份。
- [制作任务](tasks.md) 的 6.4 需对正式材料执行整库验证和回退。[制作任务](tasks.md) 的 6.5 已获用户外发许可并验证了独立 Dataset 的公开读写，当时未上传音色，首期进度另见[首期核验](first-edition.md)。
- [制作任务](tasks.md) 的 7.1 仍需正式包首次安装、物理断网、Windows 和低配真机。CUDA 克隆、系统文件选择器未实测。关联的工作台变更归档顺序见[复验入口](#复验入口)。
