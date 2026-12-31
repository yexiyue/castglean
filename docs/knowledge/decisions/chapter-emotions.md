# 朗读语气覆盖如何融入章节制作（替代原手动情绪查看方案）

2026-12-14，SQLite v27（文档 v2），适用于桌面宿主。对应[极简融合设计](../../../openspec/changes/apply-local-narration-style/design.md)与[数据格式](../../data-format.md#朗读语气覆盖)。

## 背景与取舍

此前曾引入独立手动情绪查看流程（正文浮条按钮、`/emotion` 斜杠命令、情绪结果抽屉与 28 标签检查器，持久化为 `chapter_emotions` v1）。该设计与章节分析和朗读制作脱节：用户不会逐句核对 28 个学术情绪标签，额外入口反而割裂心智。

2026-12-14 决定移除所有手动情绪查看入口与核对界面，将情绪能力收敛为“默认自动 + 按需 AI 直接代改 + 极简兜底”：

- 新书默认开启 `auto_style`，已有明确关闭设置继续有效。语气来源和音色提示按下方 2026-12-15 决策执行。
- **沿用 `chapter_emotions` 表但升级为文档 v2**：[保存工程目录](../../../src-tauri/src/project/store.rs)会删除并重建章节与来源行，因此仍只对 `projects` 建外键级联删除，日常改名或重分章不会误删覆盖。v2 文档仅保存校验后的 `source` 与按字节范围排序的受控 `NarrationCue` 覆盖（7 档受控语气，清空即删行），不存原文和原始分数；读取旧 v1 文档或来源不匹配时静默忽略。
- **AI 优先且自动局部重录**：工程助手提供 `set_narration_style` 工具直接落库，不弹审阅卡；片段检查器仅保留单行“朗读语气”下拉框（含“自动”共 8 项），选择即自动保存。两种入口在当前章节/模式已有有效完整已采用录音时，统一由[风格编辑服务](../../../src-tauri/src/chapter_audio/style_edit.rs)自动发起局部 `redo` 并在完成后自动采用，同时保留 `parentRunId` 支持一键“撤销上次重读”，且如实反馈不支持语气指令的音色。
- **保留多角色归属中的只读 `analyze_emotion`**：不改变归属代理内部按需调用本地情绪模型的只读路径。

[回归测试](../../../src-tauri/src/chapter_analysis/emotion/tests.rs)与[工具/计划测试](../../../src-tauri/src/chapter_audio/plan_test.rs)覆盖 v2 持久化、旧 v1 兼容忽略、显式覆盖优先级与助手工具读写；[验收记录](../../../openspec/changes/apply-local-narration-style/validation.md)记录自动测试与未验证边界。

## 解耦情绪标注与 TTS 后端、支持本地 Liudev / LLM 灵活切换（2026-12-15）

初版在合成阶段才判定语气，用户完成章节分析后看不到结果，并且更换音色会影响能否查看。多角色分析现将语气与原文范围一起保存，是否能表达语气留给合成规划判断。

2026-12-15，macOS 桌面宿主采用以下规则。

- `app-state.json` 的 `speech.styleAnalysisMode` 默认 `prefer_local`。有本地 Liudev 时，归属完成后按每批最多 8 段分类，不向 LLM 请求语气字段。尚未下载时由归属模型顺带标注。`llm` 始终请求可选 `cue`，省略时记为 `plain`。`local_only` 只允许本地分类。单音色旁白只使用本地模型。
- 2026-12-31，朗读设置和本书音频设置共用[当前分析方式](../../../src/lib/narration-style.ts)。设置下拉框只展示当前可执行的两种行为，自动切换由单独的勾选项控制。下载完成、清理模型或切换缓存目录时，界面按资源状态更新，保留原有的 LLM 使用限制。见[状态切换与保存回归](../../../e2e/settings/speech-settings.spec.mjs)。
- `Segment.cue` 随归属版本 v4 保存。用户可在悬停浮条与片段属性中查看。仅语气变化时，合并保留原片段身份、人工归属与审阅保护。`chapter_emotions` 中的显式选择独立保存。
- [模型目录](../../../src-tauri/src/engine/catalog.rs)统一输出 `capabilities.narration_style`。检查器和合成预检均使用该能力。显式语气优先，自动风格开启时再用分析语气。v4 未标注的片段不重复推理，旧版 v1–v3 与单音色可在合成时按需用本地模型。音色不支持时仍展示标注并提示限制。
- 归属中断后下载 Liudev 曾导致重试配置摘要变化。窗口 v11 保存 `llmCue` 与可选 `emotionRevision`，按原计划重算摘要，v9、v10 保留原摘要规则。关闭自动风格或改为仅本地后，不为未完成窗口向 LLM 请求语气。
- [恢复测试](../../../src-tauri/src/chapter_analysis/execution/tests/recovery.rs)覆盖中途下载与旧计划重试。[离线测试](../../../src-tauri/src/chapter_analysis/execution/tests/emotion.rs)覆盖过长目标隔离和实际语气入库。浏览器交互与外部模型的验证边界见[验收记录](../../../openspec/changes/apply-local-narration-style/validation.md)。
