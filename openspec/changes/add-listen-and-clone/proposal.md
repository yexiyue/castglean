# Proposal

## Why

用户听到获授权的角色对白时，希望留在播放页面，连续采集几句，马上听到角色朗读新台词。配乐和环境音会干扰克隆，因此首期就要提供本地对白提取，保留原声供用户判断。

## What Changes

- 「音色克隆」空态仅提供「导入音频」和「听声克隆」，支持文件多选与拖入。置顶小窗统一采集电脑输出或麦克风，支持智能起止、手动录制、连续采集和回听。
- 默认开启「提取人声」，首次缺少模型时明确确认下载。每段在本地异步分离、推荐选段和转写；下一句可继续采集。
- 文件和多次采集进入同一份草稿，在主窗统一剪辑、核对文字和使用权。可选用新句试听，或直接保存。情绪映射留在音色详情。
- 首期覆盖 macOS、Windows、Linux 支持的系统输出采集路径。声明真实录制范围，不承诺标签页隔离、多人提取、自动身份或情绪识别。
- 移除旧主窗录音器和小窗编辑、合成命令，保持个人音色及项目数据格式。

## Capabilities

### New Capabilities

- `system-audio-voice-cloning`：跨窗口采集会话、逐段处理、克隆试听和多参考交接。

### Modified Capabilities

无。沿用 `model-resources` 以及[克隆工作室](../build-voice-cloning-studio/proposal.md)的资源、编辑、使用权和版本语义。[高级处理](../add-advanced-voice-reference-processing/proposal.md)后续复用本期的对白提取能力。

## Impact

消费 [TaleChime 对白提取](../../../../talechime/openspec/changes/add-bandit-dialogue-isolation/proposal.md)。涉及原生权限与采集、Tauri 窗口和 IPC、模型中心、工作室素材和任务、国际化、隐私说明、三平台实机及同稿听评。本提案不改变已保存音色、工程引用或历史录音。
