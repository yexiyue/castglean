# Design

## Context

参考音频解码转码（`symphonia` → 16-bit PCM WAV）已在 `src-tauri/src/voices/studio/reference.rs` 落地。目前 TaleChime 仓库中已有 `/Volumes/yexiyue/talechime/crates/qwen3-asr`，但 `talechime` 主 crate 尚未将其导出。CastGlean 的桌面宿主约定引擎对象（非 `Send`）必须驻留在专用引擎线程，模型权重通过 `hf-hub` 下载到共享 Hugging Face 缓存并由宿主盘点。

## Goals / Non-Goals

**Goals:**
- 在 `src-tauri` 宿主中接入本地 `qwen3-asr` 推理能力，并在模型中心「分析模型」下统一盘点与按需下载。
- 在「创建音色 → 参考录音」支持先选音频、后自动转写与人工核对，且不阻塞未下载 ASR 模型的手动流程。

**Non-Goals:**
- 本次不接入云端 ASR API，不做实时麦克风流式听写。
- 不在导入参考音频时自动静默下载 ASR 大模型（仍遵循模型中心确认准备的原则）。

## Decisions

1. **ASR 模型归入「分析模型」分类并复用共享 Hugging Face 缓存**
   - **理由**：与现有的语音分析模型（ECAPA-TDNN、听感年龄/性别分类器）保持一致的下载、盘点与取消/重试体验，避免新增顶层分类。
   - **替代方案**：单独新增「语音识别」分类 → 目前仅 1 个 ASR 模型，单设分类过于稀疏。

2. **在 `talechime` 导出或宿主直接路径依赖 `qwen3-asr`，推理运行在专用引擎线程**
   - **理由**：遵循 `AGENTS.md` 的引擎线程隔离边界，避免非 `Send` 推理状态泄漏到 Tauri 命令线程，并复用宿主现有的模型缓存路径解析。

3. **转写命令消费已解码的参考音频（或临时 WAV），不改变下游 `.voice` 资产格式**
   - **理由**：`read_audio_as_wav` 已将 MP3/M4A/FLAC/OGG 统一转为标准 WAV，ASR 直接读取该 WAV 即可，无需在 ASR 层重复做容器解码。

4. **前端「先选音频、自动识别、不覆盖手写」交互**
   - **理由**：当转写框为空且 ASR 就绪时自动填充，能最大化减少操作步数；当用户已手写内容时保留原文本并提供「自动识别」按钮，避免误覆盖人工修正。

## Risks / Trade-offs

- **跨仓库接口未导出** → 需先在 TaleChime 的 `crates/talechime` 中确认或补充 `qwen3-asr` 的公共导出与模型清单，再在 CastGlean 接入。
- **首次加载 ASR 模型耗时** → 转写过程中前端需展示明确的识别中状态并禁用重复触发，失败时保留现有音频候选与手写文本。
