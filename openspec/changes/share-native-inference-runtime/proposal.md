## Why
TaleChime 依赖的 ORT rc.15 要求进程内只有一个环境。音色分析、韵律和模型加载可能在不同线程上首次执行。
## What Changes
- 桌面宿主与引擎共用运行环境和相同版本的 Candle 补丁。
- 将音色说明所用的当前文本版本与历史兼容性证据分开。
## Capabilities
### New Capabilities
- `inference-runtime`: 桌面宿主的推理环境及模型验证边界
### Modified Capabilities
## Impact
影响语音分析、WeTTS 和情绪分类构建。保留已保存的工程和历史验收证据。
