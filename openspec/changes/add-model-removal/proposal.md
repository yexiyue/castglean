## Why

模型中心仅能准备模型，手动清理数 GB 权重容易误删其他资源。

## What Changes

为合成、设计、情绪、转写和声线模型提供单项删除及残留清理，保留共享资源。

## Capabilities

### New Capabilities
- `model-removal` 单模型手动回收

### Modified Capabilities
- `native-model-preparation` 单独授权模型删除

## Impact

Rust 宿主协调任务和空闲卸载，React 仅提交模型标识和确认凭据。
