## Why

首次引导手动开启采集时，启动和此前的引导事件已丢失。

## What Changes

首次创建应用状态时默认开启匿名使用分析和自动错误报告。保留已有偏好、两个独立开关和环境禁用能力。

## Capabilities

### New Capabilities

- `onboarding-telemetry` 首次安装的采集默认值与退出规则。

## Impact

影响桌面应用状态初始化、引导和通用设置。沿用现有事件范围及存储结构。
