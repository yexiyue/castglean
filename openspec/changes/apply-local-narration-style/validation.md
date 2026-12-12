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
