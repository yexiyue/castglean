# Proposal

## Why

0.3.3 的 CUDA 启用失败只留下布尔结果，Rust 异常和本地日志无法在 PostHog 按版本排查。

## What Changes

- 增加独立授权的宿主异常与结构化日志投递，覆盖业务失败、宿主告警和 panic 恢复。
- CUDA 运行库、子进程和偏好保存分阶段诊断，保留正常 CPU 路径。

## Capabilities

### New Capabilities

- `host-fault-reporting`：统一管理宿主故障、匿名诊断及 CUDA 失败定位。

### Modified Capabilities

无。

## Impact

涉及 Rust 日志、遥测和 CUDA 模块。沿用错误报告授权和项目配置，不改工程格式或发布通道。

## 应用覆盖扩展
将诊断扩展到桌面 IPC、WebView、媒体和非正常退出。统一故障分类、关联和去重，保持官网和桌面授权隔离，不改变用户数据或自动重试行为。
