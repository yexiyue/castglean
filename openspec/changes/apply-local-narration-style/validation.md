# 本地朗读风格验证

2026-12-12 · Windows x64 · develop 基线 `0535c2b` 加本变更 · TaleChime `0812961`

## 单音色路径

在「模型中心 → 文本分析」准备 Liudev RoBERTa。在「本书音频设置 → 单音色旁白」选择 Qwen 1.7B CustomVoice 或 VoxCPM 2B 的预置音色，开启「自动朗读风格」。新生成时无需大语言模型。已有采用版本继续播放原音频，可选择「生成新版本」来应用新偏好。

- 仅当语音模型声明支持指令且在[适配表](../../../src-tauri/src/chapter_audio/style/cue.rs)内才启用。OmniVoice 接受的音色属性不包含这些自然语言情绪指令。Kokoro 的 CPU 与 CUDA 路径均保持原状。
- 仅对待合成的有声单元分类。保持正文、音色和字节边界不变，上下文仅取同章紧邻的前文，最多 120 个字符。资源损坏、缺失或推理失败时用无风格配置继续。不自动发起模型准备。
- 续跑、重录与批量继续使用旧任务的决定。重做比较策略与来源，沿用音频时复制已确定的风格。每条语音耗时的路由样本排除分类和写入时间。

## 本地分类检查

用 [40 组自写输入](../../../crates/emotion/tests/fixtures/paragraphs.json)按文件顺序逐条运行 CPU 分类，取各自最后 120 个前文字符，目标保持完整。将输出直接交给本次的 `Cue::from_prediction`。17 条带指令，23 条不带指令。前 8 条中性叙述均无指令。第 27 和 28 条的同一句话分别得到温柔和紧张。这组输入验证分支覆盖，不用于估算准确率。

| 决定 | 愉悦 | 温柔 | 克制的怒意 | 伤感 | 紧张 | 惊讶 | 无指令 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 条数 | 3 | 2 | 3 | 4 | 4 | 1 | 23 |

## 前端

通过 TypeScript、Biome、前端边界检查、20 项 Vitest 与 23 项 Edge 自动化。补充保存期间禁用生成后，再跑书籍设置和模型中心 10 项通过。Edge 使用模拟宿主，覆盖中英文、亮暗主题、小窗口与键盘、跨章节及重新打开书籍、切换制作模式和跳转准备模型。未做打包桌面端全流程验收。

## 宿主

- 在测试程序副本中嵌入 Windows Common Controls 清单。宿主库测试串行运行，605 项通过，16 项需显式运行。协议测试的 JSON 样例在本轮测试期间使用 Git 中的 LF，结束后恢复原工作区换行并确认无差异。
- 运行章节音频、书籍偏好和模型资源的 Rust 测试。86 项通过，4 项需显式运行。另行运行 `shared_hub_repairs_only_config_and_loads_offline` 通过，覆盖共享目录、快照越界防护、截断文件、同大小损坏与仅修复缺失资源。
- `cargo fmt --check`、`cargo test --test specta_export`、`cargo clippy --all-targets`、启用 `-D warnings` 的 rustdoc 与 OpenSpec 严格校验通过。Windows 的 Clippy 保留原有 `LoadedModel` 枚举变体体积差异警告。

## 真机 CPU 合成

测试使用显式临时 Hub，固定快照的现有文件以硬链接只读提供，未下载或改写权重。用同一句自写中文样文完成从风格资格检查、`drive`、本地推理、冻结单元、TaleChime 到 WAV 检查的流程。真实语音引擎由测试预加载。验证了指令和非静音产物，未对听感做盲测。

| 模型 | 音色 | 固定指令 | 产物 |
| --- | --- | --- | --- |
| Qwen 1.7B CustomVoice | `uncle_fu` | 用轻快、愉悦的语气讲述。 | 24 kHz，1.84 秒 |
| VoxCPM 2B Q8 | `narrator` | 语气轻快愉悦 | 48 kHz，2.40 秒 |

两项同时运行的调试构建共耗时约 596 秒，期间还执行了编译与其他测试，不能据此比较引擎速度。后续收紧了配置读取校验，修正了批量续跑匹配和路由计时，使用最终代码跑完宿主库回归。VoxCPM 2B BF16 仅检查了能力和适配规则，未跑真实合成。

## 多角色分析与生成

开启本书的「自动朗读风格」，准备好模型中心的 Liudev。第一次自动分析角色仍需要配置大语言模型。在人工或自动标注已经完整的章节上，选择「生成新版本」即可按当前音色应用风格。已采用的录音不受开关影响。

- [归属验证](../../../src-tauri/src/chapter_analysis/execution/tests/emotion.rs)使用自写两章样文、本地 HTTP 夹具模拟归属模型，真实运行 Rig 工具循环、独立预审、SQLite 版本发布及历史查询。首次请求可见四个工具，模型按片段 ID 查询“我好开心啊！”。本地真实 Liudev 返回 `joy`，下一轮请求收到标签，提交归属后预审只看到 `finish_analysis`。工具调用摘要和归属检查点不含目标原文或原始情绪结果。另测资源在调用前丢失，仍能提交并发布。
- [范围和预算](../../../src-tauri/src/chapter_analysis/agent_runtime/emotion.rs)覆盖多字节前文、越界、逆序、额外字段、空白、过长与耗尽次数。恢复检查覆盖后装模型不改变已冻结的无工具窗口。相同 Hub 的并行任务共享会话，切换 Hub 时隔离，结束后只保留弱引用。
- [混合音色验证](../../../src-tauri/src/chapter_audio/execution/tests/narration.rs)用真实离线 Liudev 推理、真实 SDK 能力目录和模拟语音引擎。Kokoro 旁白无指令，空白单元跳过。Qwen 角色说“我好开心啊！”时收到“用轻快、愉悦的语气讲述。”，VoxCPM 角色接着说“我好生气！”时收到“语气中透着克制的怒意”。检查了音色、原文与录音沿用。关闭后只需重做两个原先使用风格的有声单元。
- 追加验证 23 项 Edge 浏览器回归和 36 项 Vitest。浏览器使用模拟宿主，检查设置跨模式保存、保存期间限制发起、已有归属直接生成、工具活动的查阅分组与标题。中文亮色 1024×680、英文暗色 720×580 验证了布局与准备入口。TypeScript、Biome、界面边界和双语提取检查通过。另有 Tailwind 规则测试在 Windows 无法直接调用无扩展名的 Biome 启动器，临时改用本机 `biome.exe` 运行同一组断言通过。
- Windows 宿主串行回归 610 项通过、18 项默认跳过。另行指定真实快照，运行上述工具、混合音色和共享缓存修复共 3 项通过。测试程序副本嵌入 Windows 清单，协议样例采用上文的 LF 处理，结束后确认工作树样例无差异。Clippy 指出的测试多余克隆已移除，复查保留上文的 Windows 枚举大小警告。
- 未使用外部 LLM 实测调用意愿或归属准确率。未做多角色真实整章合成、盲听、原生桌面和 macOS 验收。

## 共用架构复审

2026-12-12 在相同 Windows 环境复查两轮风格接入。

- [预检与计划测试](../../../src-tauri/src/chapter_audio/plan_test.rs)对比单音色旁白和多角色中的指定角色。相同原文范围和相同音色得到相同的单元配置。使用非零章节起点，并验证空白单元没有风格。另用实际 SDK 目录及离线快照核对开关和模型能力。
- [执行回归](../../../src-tauri/src/chapter_audio/execution/tests/narration.rs)验证重录与降级后的续跑均不重新申请分类器。已完成但仍待分类的单元、章节起点不符的快照不能沿用。混合音色测试使用实际分类器和模拟合成器，分别核对指令与原文。上文两项真实合成在此次重构前运行。
- [会话回归](../../../src-tauri/src/engine/emotion/session.rs)覆盖缓存目录切换、最后一个使用者退出、加载失败后新任务重试。[工具回归](../../../src-tauri/src/chapter_analysis/agent_runtime/emotion.rs)覆盖调用等待被提前丢弃时仍需确认本地任务退出。
- 前端 TypeScript、Biome、导入和视觉边界检查通过。Vitest 通过 149 项，另用本机 `biome.exe` 通过 Windows 的 Tailwind 规则测试。Edge 使用模拟宿主通过 33 项，另行复测保存失败后的重新读取、单音色重做和多角色重做 3 项。中英文各 2,635 条消息，英文无缺失。
- Windows 宿主库串行运行 612 项通过，19 项默认跳过。单独运行其中 4 项离线检查通过，覆盖真实模型目录预检、Liudev 混合音色分类、归属工具调用和共享缓存修复。宿主测试采用前述清单与 LF 处理，测试后确认协议样例无差异。Rust 格式检查、Clippy 全目标和严格 rustdoc 通过。Clippy 仍有一条原有的 Windows `LoadedModel` 枚举大小警告。

## 复测

在 `src-tauri` 运行宿主测试。真实合成测试单独指定包含已准备快照的绝对路径 `CASTGLEAN_HUB_CACHE`，逐个运行 `cargo test --lib local_style_qwen -- --ignored --nocapture` 与 `cargo test --lib local_style_voxcpm -- --ignored --nocapture`。多角色离线验证使用同一缓存中的 Liudev 快照，运行 `cargo test --lib local_emotion_ -- --ignored --test-threads=1`。Windows 的库测试二进制需要附带仓库的 `windows-test.manifest`。不应以调试构建的时间推算正式版本性能。

## 手动查看情绪（2026-12-14，macOS Apple Silicon）

- 用独立应用标识、自写中文 TXT 和 5 个已标注片段启动 Tauri 开发窗口，未配置对话模型。确认测试库从 v26 升到 v27，初始情绪表为空。点击浮条的「分析情绪」，本地 Liudev 快照对台词给出「喜悦、兴奋」和「积极」。数据库有 1 项。输入 `/emotion` 并按 Enter，进度从 0 / 4 开始，完成后共 5 项。归属修订与人工修订均保持 5，助手运行数为 0。
- 将测试应用的模型目录切换到空目录，完全退出并启动新进程。确认仍在空目录，打开同一工程后浮条、属性、助手「查看本章情绪」和 `/emotion` 可读到原结果。点击第 3 行定位台词。点「重新分析情绪」得到模型中心提示，原结果仍可见。核对表中仍有 5 项，无正文和分数。测试后还原了隔离应用的模型目录设置。
- [宿主回归](../../../src-tauri/src/chapter_analysis/emotion/tests.rs)覆盖文件库关开、目录重写、额外选区、空标签、重新分段、输入及策略失效、UTF-8、取消与过期写入。[迁移测试](../../../src-tauri/src/database.rs)覆盖 v26 建表和删除工程时的隔离。运行 `cargo test --locked --lib`，624 项通过，22 项默认跳过。指定已有快照目录 `CASTGLEAN_HUB_CACHE` 后单独运行 `cargo test --locked --lib chapter_analysis::emotion::tests -- --ignored`，真实模型测试通过。先计算 1 项，再补齐 2 项，关库后使用空缓存命中全部结果。
- [浏览器交互](../../../e2e/chapters/chapter-emotions.spec.mjs)用合成 IPC 验证 10 项，包括中英文、亮暗主题、1024 × 680 小窗口、无默认对话模型、草稿与引用保留、选区定位、切章、重载、停止、读取失败重试和归属修改。与助手、选角、章节切换、正文选区及人工归属一起复测，70 项全部通过。浏览器的模拟存储只用于验证交互。
- Rust 格式、全目标 Clippy、严格 rustdoc、Specta 导出、前端构建、lint 和 151 项 Vitest 检查通过。中英文各 2,686 条消息，英文无缺失。
- 未在 Windows 或 Linux 原生窗口验收，也未用上述样本评估情绪分类准确率或语音听感。

## 手动结果复用复核（2026-12-14，macOS Apple Silicon）

- 重构后用同一隔离工程启动新构建。原 5 条可读，刷新第 3 条时仍显示旧结果，本地推理成功后 `/emotion` 仍返回 5 条。归属及人工修订均为 5，助手运行数仍为 0。
- 将隔离应用切换到空模型目录，退出进程，重新启动同一构建。确认目录为空，浮条、片段属性和 `/emotion` 均可查阅，主动重算提示准备模型且仍显示已保存的标签。用真实 IPC 将第 3 条的完整范围作为手动选区请求，未产生推理进度。再读时 `selection` 从假变为真，标签、完成度和记录数不变。重载后从「查看本章情绪」点击第 3 行的选区可定位原文。已恢复隔离应用的默认模型目录。
- 宿主库测试 627 项通过，22 项默认跳过。另用已准备的权重运行真实分类及无权重重开测试，通过。新用例覆盖归属过期、框选命中整段后拆分、失效片段拒绝、错误类别和重复标签、4,097 段中只缺 1 段。分类库 4 项单测和 1 项文档测试通过，另设 `CASTGLEAN_EMOTION_DIR` 指向已校验的本地快照，运行 `cargo test --locked --test local -- --ignored`，上下文、批量预测顺序、填充和复用检查通过。宿主与分类库的格式、全目标 Clippy、严格 rustdoc 以及宿主的 Specta 导出均通过。
- 前端 lint、构建和 151 项 Vitest 通过。中英文各 2,688 条消息，英文无缺失。Chromium 使用模拟 IPC 运行 73 项回归，全部通过。其中 13 项直接验证手动情绪功能，包括停止失败重试、提交先完成、归属过期回退，以及框选后手动归属不再显示旧片段。未覆盖 Windows 或 Linux 原生窗口。

## 极简融合与自动局部重录（2026-12-14，macOS Apple Silicon）

- 宿主回归覆盖新书 `auto_style` 默认开启与显式 `false` 保留、`NarrationStyle::Explicit` 与 `ChapterAudioUnitView.style` 冻结展示、`chapter_emotions` v2 受控覆盖持久化（事务外读盘校验 + 事务内重检来源、旧 v1 文档忽略与空行删除）、单音色/多角色合成计划的确定性区间覆盖合并（含单音色模式对片段/包围覆盖的匹配）、`style_edit` 单元测试（`\r`/`\r\n` 行定位、`segment_id` 解析、清除为自动时不误报不支持音色、`redo_scope` 仅重做受影响单元与过期采用录音被 `arrangement::valid` 拒绝），以及工程助手 `set_narration_style` 工具持久化/清除与 `read_analysis` 分页有界暴露。
- 运行 `cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、严格 `RUSTDOCFLAGS="-D warnings" cargo doc --no-deps`、`cargo test --test specta_export`（同步更新 `src/lib/bindings.ts`）以及 `cargo test --lib`（628 项通过、0 失败、21 项默认跳过）。
- 前端运行 `pnpm i18n:extract`（中英文各 2,703 条，英文 0 缺失）、`pnpm build`、`pnpm lint`（Biome + 视觉边界 + 前端导入边界）和 `pnpm test`（31 个测试文件、151 项全部通过）。
- Playwright Chromium 模拟宿主回归：实现阶段覆盖 `e2e/chapters/`、`e2e/assistant/`、`e2e/settings/emotion-model.spec.mjs` 与 `e2e/workspace/agent-composer.spec.mjs` 共 214 项通过；审查与简化修复后复跑 `chapter-emotions`、`book-audio-settings`、`chapter-voice-picker`、`chapter-analysis-task`、`casting-inline` 与 `agent-composer` 共 65 项全部通过，新增验证保存中触发 `chapter-narration-style-changed` 不锁死选择器也不丢失行内提示、`Field`/`FieldLabel` 的 `aria-invalid`/`aria-describedby` 无障碍关联以及瞬时读取失败保留已知覆盖状态。
- 未验证边界：本次未在原生 Tauri 桌面窗口（macOS / Windows / Linux）执行端到端真机回归，也未用外部真实 LLM 实测 `set_narration_style` 的自然语言调用准确率或真实离线 Liudev / Qwen / VoxCPM 权重的听感效果。

## 解耦情绪标注与 Liudev / LLM 策略切换（2026-12-15，macOS Apple Silicon）

- 宿主回归覆盖 `speech.styleAnalysisMode` 的持久化与校验、`EmotionStrategy::resolve` 策略矩阵，以及按计划启用的 LLM 提示词与工具契约。多角色分析按需写入 `Segment.cue`，显式覆盖优先。宿主兼容 v1 至 v3，但只允许 v4 已分配片段携带受控语气。仅更新语气时保留人工归属保护，同范围更正说话人时保留分析语气。
- 恢复回归覆盖 v11 窗口冻结 `llmCue` 与可选 `emotionRevision`、v9/v10 旧摘要兼容、中断后下载 Liudev 继续原 LLM 计划，以及切换仅本地后未完成窗口停止请求 LLM 语气。多角色 v4 直接消费分析语气，单音色自动风格仅用本地模型。
- Rust 通过 `cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`RUSTDOCFLAGS="-D warnings" cargo doc --no-deps`、`cargo test --test specta_export` 与 `cargo test --lib`（640 项通过、0 失败、21 项默认跳过）。
- 设置 `CASTGLEAN_HUB_CACHE` 指向已缓存的 Liudev 权重，运行 `cargo test --lib local_emotion_ -- --ignored --test-threads=1`，3 项通过。覆盖真实本地批量推理、同批空白与超长输入隔离、语气随归属结果入库、混合音色指令与本机模型目录预检。
- 前端通过 `pnpm i18n:extract`（中英文各 2,719 条，英文 0 缺失）、`pnpm lint`、`pnpm test`（32 个文件、154 项）与 `pnpm build`。Vite 仍提示部分产物超过 500 kB、中文词典同时静态与动态导入。
- Playwright Chromium 配合模拟宿主运行 `chapter-emotions`、`book-audio-settings`、`group-speaker-attribution`、`chapter-voice-picker`、`speech-settings`、`emotion-model`、`chapter-analysis-task`，共 47 项通过。覆盖生成前显示语气、显式覆盖、群体与单人音色限制、单音色本地准备入口、设置同步、读取失败重试与保存失败。检查中英文、亮暗主题和窄窗布局。
- 归属 LLM 使用本机 HTTP 夹具。未验证外部 LLM 的标注准确率、真实 Qwen / VoxCPM 合成听感或原生 Tauri 窗口交互。
