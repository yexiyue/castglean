# Tasks

## 1. 宿主：偏好与环境变量

- [x] 1.1 `TelemetryPreferences` 新增 `internal_install`（serde 默认 false）；`telemetry.rs` 新增 `is_internal_by_env()` 解析 `TALETWILL_ANALYTICS_INTERNAL`。验证：单测覆盖四种真值、大小写与空白。
- [x] 1.2 `TelemetryState::sync` 把偏好写入内部状态；`build_payload` 增加 `internal` 参数并写入 `is_internal`；工作队列、错误报告投递、首启补报三处调用传入有效值（偏好或环境变量）。验证：单测断言三类载荷都含 `is_internal`。
- [x] 1.3 `AppStateSnapshot` 新增 `telemetry_internal`；新增 `app_state_set_internal_install` 命令与 `AppState::set_internal_install`，提交后同步遥测状态，不创建安装标识、不轮换错误纪元。验证：单测覆盖持久化、旧文件缺字段按关闭读取、切换标记不生成安装标识。

## 2. WebView 与设置

- [x] 2.1 重新生成 bindings；`onboarding-state.ts` 根据 `telemetryInternal` 同步有效值，暴露 `telemetryInternalForced` 与 `setInternalInstall`；`telemetry.ts` 的 `syncTelemetryState` 接收内部标记并同步到 `direct-transport.ts` 的 `desktopContext()`。验证：单测断言直连事件与 SDK 事件都带 `is_internal`。
- [x] 2.2 `telemetry-privacy-fields.tsx` 的 settings 变体新增「标记为内部测试安装」开关，wizard 变体不展示；环境变量强制时显示说明并禁用。验证：Playwright 覆盖两种变体与强制状态；核对中英文文案与亮暗主题。

## 3. 验证与文档

- [x] 3.1 `cargo fmt --check`、`cargo clippy` 与相关单测通过；`pnpm lint`、`pnpm exec tsc --noEmit` 与相关单测通过。
- [x] 3.2 `docs/posthog-release.md` 与知识库记录 `is_internal` 的过滤条件、环境变量与开关位置；`openspec validate tag-internal-installs --strict` 通过。
