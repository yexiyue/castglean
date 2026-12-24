# Proposal

## Why

在「创建音色 → 参考录音」流程中，用户导入自己的参考音频（WAV/MP3/M4A/FLAC/OGG）时，目前必须先手动输入完整且准确的参考文本，才能选择音频建立候选。对于从游戏、视频或外部渠道下载的语音片段，手动听写文本门槛高、易出错；而兄弟仓库 TaleChime 已具备 `qwen3-asr` 本地语音识别能力，接入后可在导入参考音频时自动识别字幕并填入转写框，用户只需核对修正即可。

## What Changes

- **接入本地 ASR 引擎与模型管理**：在模型中心「分析模型」分类下增加本地 ASR 模型（`qwen3-asr`）的盘点、按需下载、加载与状态查询；在 `src-tauri` 宿主中接入 ASR 推理能力（需先在 TaleChime 导出或在宿主中直接依赖 `qwen3-asr` crate）。
- **新增参考音频转写命令**：在 `voices::studio` 中提供根据已解码参考音频（或临时候选音频）执行本地 ASR 转写的 Tauri 命令，返回识别文本与语言信息。
- **优化「参考录音」创建交互**：允许用户先选择参考音频（不再强依赖先填转写）；当本地 ASR 模型已就绪时，自动触发识别并填入「准确转写」框（若框内已有用户手写内容，则提供显式「自动识别」按钮由用户决定是否覆盖）；当 ASR 模型未下载时，不阻塞流程，保留原有手动输入方式并给出轻量引导。

## Capabilities

### New Capabilities
- `reference-audio-asr`: 参考音频导入时的本地 ASR 自动转写、模型按需准备状态感知，以及先选音频后人工核对转写的工作流。

### Modified Capabilities
- （无：现有 `voice-asset-transfer` 与 `model-resources` 的既有契约不变，仅在模型中心与音色创建页增量扩展 ASR 能力）

## Impact

- **跨仓库依赖**：`/Volumes/yexiyue/talechime/crates/qwen3-asr`（目前尚未在 `talechime` 主 crate 中导出，需确认导出方式或直接路径依赖）。
- **Rust 宿主 (`src-tauri`)**：模型清单与缓存盘点、专用引擎线程的 ASR 会话管理、`voices::studio` 转写命令及 `bindings.ts` 导出。
- **前端 (`src/`)**：`src/components/voices/voice-studio-page.tsx` 的参考录音表单校验顺序、识别中状态与「自动识别」操作；模型中心展示 ASR 模型条目；中英文文案（`src/locales/zh/messages.po`、`src/locales/en/messages.po`）。
