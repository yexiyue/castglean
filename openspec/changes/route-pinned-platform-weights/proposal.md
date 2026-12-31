# Proposal

## Why

用户需要自动选择国内可用的权重来源，并在中断后继续下载。直接替换整个 Hub 地址会使配置和许可文件失效。

## What Changes

向导和存储设置提供独立开关。下载任务使用 SDK 的匿名平台策略，保留原主源、确认内容、暂停和恢复语义。

## Capabilities

### New Capabilities

- `automatic-weight-sources` 逐文件自动选源与断点恢复。

### Modified Capabilities

无。既有主源限流规则仅作用于主源。

## Impact

影响桌面引擎设置、向导、资源下载和文案。未启用时保持既有行为，不增加服务端。
