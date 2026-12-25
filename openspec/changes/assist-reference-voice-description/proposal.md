# Proposal

## Why

在「创建音色 → 参考录音」流程中，「声音描述」目前是必填项（下游多角色选角的特征匹配与年龄冲突校验依赖该文本），但表单仅提供一个空白输入框。用户往往不知道该如何专业地描述一段录音的声线特征，容易直接粘贴转写文本凑数，反而干扰后续选角效果。项目已集成纯声学特征提取及可选本地音色分析模型（`speaker-gender`、`speaker-age`、`speaker-ecapa`），并具备全局 LLM 服务配置，将其接入参考录音创建流程后，可在保留必填契约的同时大幅降低填写门槛。

## What Changes

- **暂存参考音频的本地音色分析**：复用 `castglean_voice_analysis` 与 `engine::voice_models`，新增针对参考录音暂存音频的只读分析命令（`analyze_voice_reference_audio`）。未下载分类模型时自动退化为纯声学计算（基频、语调跨度、频谱平衡），已下载哪些分类模型就叠加哪些结果。
- **两级声音描述生成（模板兜底 + 可选 LLM 润色）**：新增 `describe_voice_reference_audio` 命令。基于结构化 `VoiceAnalysis`（及用户已点选的特征短语）先构造符合选角关键词规范的确定性模板描述；若已配置默认 LLM，则发送受约束的提示词由 LLM 组织为 1–2 句克制自然的描述，LLM 不可用或失败时自动回退到模板描述。
- **优化「参考录音」表单交互**：导入参考音频后自动执行本地音色分析并展示听感估计；若「声音描述」为空则自动生成初稿，已有手写内容时不静默覆盖；提供显式「自动生成」/「AI 生成描述」按钮及快捷特征标签，保持入库必填校验与无模型零阻塞承诺不变。

## Capabilities

### New Capabilities
- `reference-voice-description`: 参考录音暂存音频的本地音色分析、确定性模板与可选 LLM 润色的两级声音描述生成，以及不覆盖手写内容的渐进辅助交互。

### Modified Capabilities
- （无：保留「声音描述」入库必填契约与现有 `voice-trait-analysis` 权限边界，不将分析结果自动提升为选角性别/年龄硬授权）

## Impact

- **Rust 宿主 (`src-tauri`)**：`voices::analysis` 抽出单条 WAV 分析入口；新增 `voices::studio::description` 模块实现模板格式化与受控 LLM 润色；`voices::studio::commands` 与 `lib.rs` 注册新命令并重新导出 `src/lib/bindings.ts`。
- **前端 (`src/`)**：`src/components/voices/reference-recording-form.tsx` 与 `src/components/voices/voice-studio-page.tsx` 接入分析状态、听感估计行、生成描述操作与快捷特征标签；同步更新中英文文案（`src/locales/zh/messages.po`、`src/locales/en/messages.po`）与桌面测试夹具（`tests/helpers/desktop-fixture.tsx`）。
