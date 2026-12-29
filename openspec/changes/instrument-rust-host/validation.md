# 本地验证

2026-12-29，macOS arm64。基于 0.3.3 后的开发工作区。

## 第一阶段：宿主与 CUDA

- `cargo test --locked` 通过 901 项，失败 0 项，按现有条件忽略 39 项。包含 899 项宿主单元测试、绑定导出和语音后端编译覆盖。导出的 `bindings.ts` 无变化。
- `cargo fmt --all -- --check`、`cargo clippy --locked --all-targets -- -D warnings`、`RUSTDOCFLAGS="-D warnings" cargo doc --locked --no-deps`、`git diff --check` 通过。
- 使用本地接收端核对异常 JSON、指纹、OTLP protobuf、鉴权头、命名业务事件与异常、日志三者的 `report_id` 关联及 WARN 只发日志。接收端返回 503，不产生递归请求。覆盖使用分析独立关闭、撤回授权、身份切换、禁用、未知字段过滤、合成队列满、同一位置多次 panic、并发写入上限、日志目录不可写、撤权再开启和重复上报抑制。启动错误路径使用缺失、损坏、开启和关闭授权的本地配置验证只读行为。
- 使用测试数据验证驱动版本和多卡选择，回环验证分段下载重试、续传、范围错误、校验、损坏压缩包和缓存复用。以本地子进程区分意外退出、畸形响应、设备不可用、模型不可用和输出失败。通过回环检查负数退出码在命名事件和异常中不丢失。
- [覆盖表](../../../docs/posthog-release.md#覆盖范围与查找方式)按代码出口审查。协议、授权、取消和分类有自动化用例，实际桌面业务逐项制造故障尚未验证。
- `ohmyrust audit --strict` 未通过。以 `git archive 71d894ca` 导出的 `src-tauri` 为对照，在相同环境分别运行审计，错误由 65 条降至 63 条，警告均为 51 条。按文件、规则和数量比较，没有新增项，消除两条 `telemetry.rs` 的 `SILENT_ERROR_DROP`。未新增豁免。
- 未向 PostHog 生产项目发送测试数据。未验证线上聚合、实际退出时的网络交付或 Windows/Linux 安装包与 NVIDIA 真机。历史事件无法反推 0.3.3 的故障原因。

## 第二阶段：应用覆盖

- 最终 `cargo test --locked` 通过 910 项，失败 0 项，按既有条件忽略 39 项。含 908 项单元测试和两个集成用例。回环接收端核对 WebView 与宿主共用的授权、异常 JSON、JS 帧、OTLP 解码、相同 `report_id` 以及端点返回 503 时不递归。验证中断标记、多开互斥、panic 去重、撤权再授权、安装器失败后重新启用监测、刷新及连续未响应的判定。
- Rustfmt、严格的全目标 Clippy、严格 rustdoc、OpenSpec 与差异检查通过。`ohmyrust audit --strict` 仍有 63 条错误、51 条警告。按文件、规则与数量对比 `71d894ca` 没有新增项。

- 在同一工作区重新运行 Specta 导出。213 个生成命令和 13 种全局事件共用拒绝处理。命令数量表示入口数，不能换算为异常捕获率。订阅仅覆盖实际使用的全局 `listen`，不包含插件内部调用。
- `pnpm test --maxWorkers=3` 通过 60 个文件、427 项测试，包含拒绝码分类、保留原异常、取消与重复抑制、路由、播放、录音、导入、模型订阅、助手回放与 JS 帧映射。`pnpm lint`、`pnpm build` 通过。Vite 提示部分分块大于 500 kB。
- Playwright 在 Chromium 通过 8 项，覆盖 `settings/fault-reporting`、`settings/setup-telemetry`、`voices/clone-consent`、`chapters/listening-telemetry` 和 `workspace/import-telemetry`。用模拟 Tauri 通道在浏览器触发脚本边界、未处理拒绝、取消、命令与订阅失败，检查脱敏、诊断自身失败不递归和零外部请求。中英文首次启用和独立关闭使用小窗口、亮暗两种主题。没有向生产注入测试事件。
- 线上[稳定性看板](https://us.posthog.com/project/844644/dashboard/2562425)先单独执行查询，再更新和回读 4 项，包括前端、模型准备两个明细和两条合并告警。原 5 条告警仍开启，两组合并规则分别按每小时每组 2 次、3 次触发，未修改阈值或通知对象。只读扩大到 14 天，新口径可读出旧版 2 次 Kokoro 合成失败、1 次大模型网络失败。正式规则仍是一小时。旧版 CUDA 使用分析事件没有诊断标识，不补算为新异常。
- 项目凭据不允许列出组织项目，未确认可用于写入验收的隔离项目。缺少 `logs:write`，未新建 Logs 专属告警。实际线上入库、源码映射、分组和通知触发仍待验证。没有运行 Windows 或 Linux 正式安装包、真实麦克风、GPU 或强制终止桌面进程。

## 第三阶段：二次审查

- 浏览器复现了异步包装后的字符串拒绝重复上报。零延时定时器可能先于浏览器拒绝事件执行。改为对固定码和同一错误对象保留 1 秒传播窗口后，Chromium 的 `settings/fault-reporting` 连续 5 次通过。独立的两次命令失败仍各自上报。
- `pnpm test --maxWorkers=3` 通过 60 个文件、434 个用例。前端 lint 和生产构建通过，Vite 仍有大分块提示。Playwright 单线程重新运行第二阶段的场景并加入 `chapters/chapter-real-media`，10 项通过，含真实 PCM 播放和损坏 WAV 恢复。浏览器通过模拟宿主桥验证诊断，不代表 PostHog 已接收。
- `python3 -B -m unittest discover -s .github/scripts -p test_posthog_release.py` 离线通过 10 项，包含错误令牌在处理映射前被拒绝。未触发外部上传或发版。
- `ohmyrust audit --strict` 为 63 条错误、51 条警告。按文件、规则和数量与 `71d894ca` 对照未新增项，没有增加豁免。
- macOS arm64 运行 `TALETWILL_TELEMETRY_DISABLED=1 cargo run --locked --example audio_cancel`。原生 WebKit 处理 4,001 次正常和被取消的音频请求，额外返回一次 500，回调匹配到指定的本地播放 UUID 一次。示例无外发，分段重试和媒体回调的合并另由宿主测试覆盖。
- 两个诊断包测试并行运行时，导出成功日志的断言曾在全量测试中连续失败两次，单跑和仅运行相关用例未复现。两个用例现均安装捕获订阅器，避免同一 tracing 调用点首先在无订阅器的线程上登记。新增断言检查预览内容与导出文件名不出现在日志中。
- 修复后连续两轮 `cargo test --locked` 均通过。首轮 912 项单元测试加 2 项集成测试，次轮 913 项单元测试加 2 项集成测试，均忽略 39 项。两轮之间合入的独立提交 `057e362e` 增加一个分发渠道测试。两次导出均确认前端帧类型不含文件名，错误授权代次不进入绑定。再次核对发布脚本离线测试、格式和文档。
- 最终 Rustfmt、全目标 Clippy（拒绝警告）、rustdoc（拒绝警告）、OpenSpec 严格校验及差异检查均通过。本轮没有验证线上源码映射与入库，Windows、Linux 及真实 GPU 仍须另验。
