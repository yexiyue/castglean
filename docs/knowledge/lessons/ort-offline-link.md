# macOS 调试构建找不到 ONNX Runtime

2026-12-26，Apple Silicon，ort-sys 2.0.0-rc.13。启用声线分析后，用环境变量 `CARGO_NET_OFFLINE=true` 启动 Tauri dev 时出现 ort_sys 的链接错误，即使本机已有静态库。该版本构建脚本把这个变量列在 SKIP_DOWNLOAD 中，在检查预编译库缓存前就返回。

本机验证时移除该环境变量，保留原有静态库缓存，重新启动隔离 Tauri 窗口成功。直接运行宿主测试可使用 `cargo test --locked --offline`。没有验证全新机器或其他平台。这里涉及的是运行库链接，与 Hub 模型缓存和权重下载无关。
