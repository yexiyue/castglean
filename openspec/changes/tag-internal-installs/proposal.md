# Proposal

## Why

生产 PostHog 项目同时接收开发机、CI 运行器和真实安装的事件，而 `channel` 只区分 stable/candidate：开发机上通过更新通道安装的正式包与用户拿到的字节相同，看板无法区分。2026-12-25 至 12-30 的 1,993 条事件中，9 个有设备画像的安装里 5 个来自两台开发机、2 个来自云主机，激活与收听漏斗全部被这部分流量污染。

## What Changes

- 桌面宿主、WebView、首启补报和错误报告的每个事件新增布尔属性 `is_internal`。
- 新增宿主持久化偏好 `telemetry.internal_install`，在「设置 → 通用设置」提供「标记为内部测试安装」开关；首次引导不展示该开关。
- 新增环境变量 `TALETWILL_ANALYTICS_INTERNAL`，为 CI 与脚本化验收按进程标记内部安装，不写入偏好。
- 应用状态快照新增 `telemetry_internal`（偏好或环境变量的有效值）供 WebView 使用。
- 不改变匿名边界：标记只增加一个布尔属性，不新增身份信息，不改变是否上报与上报目标。

## Capabilities

### Modified Capabilities
- `desktop-operations`：新增内部安装标记要求。该能力目前只存在于活动变更 `operate-desktop-posthog` 的增量中，归档时按能力时间线并入。

## Impact

- 宿主：`src-tauri/src/telemetry.rs`（偏好同步与事件载荷）、`src-tauri/src/telemetry/diagnostics/delivery.rs` 与 `telemetry/launch.rs`（两处载荷调用）、`src-tauri/src/app_state.rs` 与 `app_state/store.rs`（偏好字段、快照、新命令）。
- WebView：`src/lib/telemetry.ts`、`src/lib/direct-transport.ts`、`src/lib/onboarding-state.ts`、`src/components/settings/telemetry-privacy-fields.tsx`，以及重新生成的 `src/lib/bindings.ts`。
- 线上：现有看板需追加 `is_internal != true` 过滤；本变更不批量修改线上分析项。
