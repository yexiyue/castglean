## Why

首版先让有干净单人录音的用户完成克隆并听到正文。音乐、多人和强噪声素材需要额外模型、平台验证及独立听评，推迟到有真实样本和需求证据后实施。

## What Changes

- 接收[克隆工作台](../build-voice-cloning-studio/tasks.md)原 6.1 至 6.3。独立排期，不阻塞首版。
- 用户主动选择时准备本地模型，支持降噪、背景音乐检测与人声伴奏分离、说话区间选择及目标人声提取。
- 保留原声与手动流程，不改变多参考、情绪版本、绑定和既有播放归因。

## Capabilities

### New Capabilities

- `advanced-voice-reference-processing`：可选资源准备、分析、分离、试听和可撤销应用。

### Modified Capabilities

无。复用克隆工作台的会话、素材修订和授权边界。

## Impact

涉及模型中心、Tauri 资源队列、音频处理、克隆编辑器与匿名事件。评估 TaleChime 接口与许可后再决定模型和跨仓依赖。首版不增加下载、存储或计算要求。
