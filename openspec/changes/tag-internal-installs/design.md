# Design

## Context

- 共享属性集中在 `build_payload`（`src-tauri/src/telemetry.rs`），被工作队列、错误报告投递（`telemetry/diagnostics/delivery.rs`）和首启补报（`telemetry/launch.rs`）三处调用。WebView 通过 `direct-transport.ts` 的 `desktopContext()` 与 `telemetry.ts` 的 `before_send` 注入同类属性。
- `channel` 由构建期 `TALETWILL_UPDATE_CHANNEL` 或版本号决定（`app_channel`），不能表达运行期事实。
- 已有先例：环境变量 `TALETWILL_TELEMETRY_DISABLED` 与快照字段 `telemetry_disabled` 把宿主事实投影给 WebView。
- 隐私偏好 `TelemetryPreferences` 持久化在 app-state.json，缺失字段按默认值读取。

## Goals / Non-Goals

**Goals:**
- 一个布尔属性覆盖全部事件来源，看板用一条过滤即可排除。
- 开发机上通过更新通道安装的正式包也能被标记。
- CI 不改偏好文件即可标记。

**Non-Goals:**
- 不把内部安装的事件改发到其他项目：开发验收仍需在生产项目里看到自己的事件。
- 不自动推断"内部"（硬件指纹、`.git` 目录等）：误判会把真实用户静默排除。
- 不批量修改线上看板与洞察，文档给出过滤条件。
- 不改 `channel` 语义。

## Decisions

1. **运行期偏好加环境变量，而非构建期标记。** 开发机日常运行的是通过更新通道获得的正式安装包，与用户拿到的字节相同，构建期标记无法区分。设置页开关一次持久化、跨更新保留。
2. **环境变量按进程生效、不落盘。** 与 `TALETWILL_TELEMETRY_DISABLED` 同一解析规则，用于 GitHub Actions 托管运行器和脚本化验收。
3. **有效值由宿主计算并放入快照 `telemetry_internal`。** WebView 不自行解析环境变量，保证两端一致；设置开关显示偏好值，环境变量强制时禁用。
4. **独立命令 `app_state_set_internal_install`。** 不改动 `app_state_set_telemetry` 的签名与错误报告纪元轮换逻辑；切换标记不创建安装标识、不撤销授权、不清空队列。
5. **`build_payload` 增加 `internal` 参数。** 三处调用点都持有遥测状态，避免全局可变静态。
6. **WebView 用 `desktopContext()` 统一携带 `is_internal`。** `direct-transport.ts` 不能反向依赖 `telemetry.ts`，沿用 `observeDesktopPlatform` 的观察者模式，由 `syncTelemetryState` 同步。

## Risks / Trade-offs

- [旧事件没有 `is_internal`] → 过滤条件用 `is_internal != true` 而不是 `= false`，历史数据继续可见；文档注明。
- [看板维护者忘记加过滤] → 发版文档与知识库写明；v0.3.9 的 6 张新图按需追加。
- [开发机忘记开启] → 可在开发机全局设置环境变量；首次引导不展示开关是刻意的，避免普通用户误开。
- [错误报告同样被开发机污染] → 错误报告与产品事件使用同一标记，不改变错误报告的独立授权。
