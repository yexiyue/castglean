# 朗读语气覆盖如何融入章节制作（替代原手动情绪查看方案）

2026-12-14，SQLite v27（文档 v2），适用于桌面宿主。对应[极简融合设计](../../../openspec/changes/apply-local-narration-style/design.md)与[数据格式](../../data-format.md#朗读语气覆盖)。

## 背景与取舍

此前曾引入独立手动情绪查看流程（正文浮条按钮、`/emotion` 斜杠命令、情绪结果抽屉与 28 标签检查器，持久化为 `chapter_emotions` v1）。该设计与章节分析和朗读制作脱节：用户不会逐句核对 28 个学术情绪标签，额外入口反而割裂心智。

2026-12-14 决定移除所有手动情绪查看入口与核对界面，将情绪能力收敛为“默认自动 + 按需 AI 直接代改 + 极简兜底”：

- **新书默认开启 `auto_style`**：支持语气指令的预置音色（Qwen 1.7B CustomVoice、VoxCPM 2B）自动推断语气，缺少本地情绪模型或音色不支持时静默回落原声，无需用户逐句核对。
- **沿用 `chapter_emotions` 表但升级为文档 v2**：[保存工程目录](../../../src-tauri/src/project/store.rs)会删除并重建章节与来源行，因此仍只对 `projects` 建外键级联删除，日常改名或重分章不会误删覆盖。v2 文档仅保存校验后的 `source` 与按字节范围排序的受控 `NarrationCue` 覆盖（7 档受控语气，清空即删行），不存原文和原始分数；读取旧 v1 文档或来源不匹配时静默忽略。
- **AI 优先且自动局部重录**：工程助手提供 `set_narration_style` 工具直接落库，不弹审阅卡；片段检查器仅保留单行“朗读语气”下拉框（含“自动”共 8 项），选择即自动保存。两种入口在当前章节/模式已有有效完整已采用录音时，统一由[风格编辑服务](../../../src-tauri/src/chapter_audio/style_edit.rs)自动发起局部 `redo` 并在完成后自动采用，同时保留 `parentRunId` 支持一键“撤销上次重读”，且如实反馈不支持语气指令的音色。
- **保留多角色归属中的只读 `analyze_emotion`**：不改变归属代理内部按需调用本地情绪模型的只读路径。

[回归测试](../../../src-tauri/src/chapter_analysis/emotion/tests.rs)与[工具/计划测试](../../../src-tauri/src/chapter_audio/plan_test.rs)覆盖 v2 持久化、旧 v1 兼容忽略、显式覆盖优先级与助手工具读写；[验收记录](../../../openspec/changes/apply-local-narration-style/validation.md)记录自动测试与未验证边界。
