# Proposal

## Why

现有桌面版本重复管理系统运行库，固定了显卡架构、模型和输出规格，导致已有环境无法复用，克隆与风格也无法进入 GPU 流程。

## What Changes

- **BREAKING** 删除私有运行库准备、下载状态与 Kokoro 专用协议。仅使用系统运行库，缺失时引导前往 NVIDIA 官网。
- 按构建目标与引擎探测结果选择推理进程，扩展 RTX 30、40、50 系列的验证范围。
- IndexTTS 2.5 复用 TaleChime 的 cuDNN 加速。缺少系统 cuDNN 时不影响其他模型使用 CUDA。
- 统一章节预置、参考音色、风格、回读、取消与恢复中的设备选择和输出验证。

## Capabilities

### New Capabilities

- `system-cuda` 系统 CUDA 检测、按模型选择、章节推理与分发。

### Modified Capabilities

无。取代未归档 release-desktop-app 变更中私有运行库的要求。

## Impact

涉及桌面构建、章节生产、设置和初始化向导，依赖 TaleChime 同名变更。保留用户文件，不扫描或迁移旧运行库。
