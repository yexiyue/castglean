# Proposal

## Why

音色克隆的参考逐字稿需要忠实保留录音内容。先自动转写再核对可以减少手填负担。首次准备 Qwen3-ASR 需要约 1.58 GB，提供更小的本地模型可以缩短开始使用前的等待。

## What Changes

- 通过 TaleChime 公开接口接入 SenseVoiceSmall INT8 和 Qwen3-ASR 0.6B，在模型中心分别管理。首次设置只推荐一项。
- **新增参考音频转写命令**：在 `voices::studio` 中提供根据已解码参考音频（或临时候选音频）执行本地 ASR 转写的 Tauri 命令，返回识别文本与语言信息。
- 音色克隆允许先选文件或采集声音，空白逐字稿可自动转写，已有手写内容仅在用户明确要求时替换。没有模型时保留手动输入。

## Capabilities

### New Capabilities
- `reference-audio-asr`: 参考音频导入时的本地 ASR 自动转写、模型按需准备状态感知，以及先选音频后人工核对转写的工作流。

### Modified Capabilities
- （无：现有 `voice-asset-transfer` 与 `model-resources` 的既有契约不变，仅在模型中心与音色创建页增量扩展 ASR 能力）

## Impact

- TaleChime 导出独立的 QwenTranscriber 和 SenseVoiceTranscriber。宿主复用固定资源清单。
- **Rust 宿主 (`src-tauri`)**：模型清单与缓存盘点、专用引擎线程的 ASR 会话管理、`voices::studio` 转写命令及 `bindings.ts` 导出。
- 前端涉及音色克隆、首次设置、模型中心、朗读设置和中英文翻译。
