## Why

单音色章节可在没有角色归属时生成。为验证本地模型能否为 #3 的段落朗读规划提供情绪信号，需要独立于桌面宿主和 TTS 的可测推理入口。

## What Changes

- 在 crates/ 下封装 liudev 的上下文多标签 CPU 分类及本地性能示例。
- 只接收调用方提供的资源和文本。暂不接入章节计划、模型下载、工程持久化、风格指令或 UI。

## Capabilities

### New Capabilities

- `local-emotion-inference`：用可复用实例评估前文与目标段落。

### Modified Capabilities

无。

## Impact

增加独立 Rust 构建入口，不变更 src-tauri 的依赖、发行物或工程格式。模型授权仍待确认，不分发权重。
