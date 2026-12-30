# Proposal

## Why

新用户多角色首听等待约 89 分钟。请求失败、资源缺失、角色未匹配在队列中丢失原因。部分失败与大模型传输警告时间接近，不能据此推断具体 HTTP 状态。需要用实际可用资源驱动开听并能追踪故障。

## What Changes

- 统一收听前准备、可取消继续、分析故障与自动选角恢复。保留用户选择、旧录音、原文及有效分析。
- 补齐模型请求、收听和试听的最小化信号，分开统计操作、合成与实际播放。
- 将已发布的系统 CUDA 与协议 v4 纳入专项回归。

## Capabilities

### Modified Capabilities

- personal-listening

## Impact

涉及 Rust 网络、分析任务、收听、选角、音色工作室、匿名统计和 WebView。交付范围见 [v0.3.8 发行说明](../../../.github/release-notes/v0.3.8.md)。
