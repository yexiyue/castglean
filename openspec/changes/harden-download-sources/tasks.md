# Tasks

## 1. 凭据边界

- [x] 1.1 `EngineSettings::download_config` 只在端点类型为官方时附带 `download_token`；设置页凭据说明写明「仅发送至 huggingface.co」。验证：单测覆盖官方附带、镜像与自定义不附带、旧设置文件含 `downloadToken` 仍可读取。

## 2. 来源表与真实探测

- [x] 2.1 `setup.rs` 新增 `KNOWN_SOURCES`（官方源、社区镜像）并把探测改为 HEAD 解析请求（5 秒超时、不跟随跳转、2xx/3xx/429 可达，429 显示限流并排除自动选择）；`PreflightReport` 改为 `sources: Vec<EndpointProbe>`，推荐从表里取。验证：用回环 HTTP 服务覆盖 200、302、429 可达与 404、超时不可达，以及「TCP 可连但 HTTP 超时判不可达」。
- [x] 2.2 新增命令 `setup_probe_endpoint(endpoint)` 并注册。验证：单测覆盖非法地址被拒绝、合法地址返回探测结果。
- [x] 2.3 重新生成 bindings；向导下载源改为单选列表，每行显示状态、延迟与推荐标记；系统预检移除两个固定端点行；自定义输入停止 500 毫秒后自动探测并就地显示。验证：Playwright 覆盖行渲染、推荐标记、自定义探测触发与不合法地址不探测。

## 3. 限流回退

- [x] 3.1 `engine.rs` 提供以指定端点重建 registry 的入口。验证：单测断言下载配置端点为备选且缓存目录不变。
- [x] 3.2 `resources.rs` 把「失败后是否回退」抽成纯函数（已知镜像 ∧ 限流 ∧ 检查点未失败），并发探测备选、重建 registry、重新解析与计划、发布新的下载基线、运行一次回退传输；切换前更新任务登记客户端。验证：单测覆盖镜像限流触发、自定义端点不触发、检查点失败不触发、非限流不触发、无备选时直接失败。
- [x] 3.3 `Failure::Model` 增加可选 `fallback_from`；回退时 `model_prepare_completed` 与 `model_prepare_failed` 写入 `fallback_from` 且 `endpoint_type` 反映实际端点。验证：单测断言两类结果及取消时检查点失败的来源字段，代码审查确认传输结束后只按最终状态分派一次。真实限流续传与线上事件仍待验证。

## 4. 首次引导与验证

- [x] 4.1 向导移除 Token 输入。验证：Playwright 断言向导不渲染凭据字段；核对中英文文案与亮暗主题。
- [x] 4.2 `cargo fmt --check`、`cargo clippy` 与相关单测通过；`pnpm lint`、`pnpm exec tsc --noEmit` 与相关单测通过；`openspec validate harden-download-sources --strict` 通过。
- [x] 4.3 `docs/posthog-release.md` 与知识库记录凭据规则、探测口径、来源表与 `fallback_from` 读法；README 状态同步。
