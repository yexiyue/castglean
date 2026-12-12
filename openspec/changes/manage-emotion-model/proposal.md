## Why

情绪分类需要可验证的模型资源。桌面已有统一的下载确认、进度、暂停和缓存，新增另一套下载器会造成重复文件与状态分歧。

## What Changes

- 在模型中心提供本地情绪分类资源，沿用现有模型准备与验证命令、任务和 Hub 配置。
- 单一模型清单同时服务于推理和下载。情绪模型不进入语音推荐、选角或合成设备选择。
- 不启用自动下载，不改变章节演绎或交付模型权重。

## Capabilities

### New Capabilities

- `emotion-model-resources`：模型中心共用的情绪资源管理。

### Modified Capabilities

无。

## Impact

涉及 crates/emotion、宿主引擎资源边界、任务身份、模型中心和资源订阅，不改变正文与章节格式。
