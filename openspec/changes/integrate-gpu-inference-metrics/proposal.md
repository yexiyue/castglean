## Why
织声尚未使用合并后的推理 SDK。现有合成事件无法区分模型、加载成本和首次返回音频的时间。
## What Changes
同步 SDK 与 Candle，统一向导和设置，自动选择原生加速、Vulkan 或 CPU，支持手动切换，补充章节和试听的匿名性能观测及查询。
## Capabilities
### New Capabilities
### Modified Capabilities
- desktop-operations: 推理设备与性能分析。
## Impact
涉及桌面构建、设备映射、章节执行与产品分析。保持 CUDA 协议和授权边界，不发布。

## Windows 组件交付
取代 unify-cuda-inference 中仅系统运行库的限制。主包仅含 CPU 和 Vulkan。按用户操作下载匹配的独立程序和必要运行库，允许继续使用已安装的兼容系统 CUDA。Linux、macOS 的交付策略保持不变。
