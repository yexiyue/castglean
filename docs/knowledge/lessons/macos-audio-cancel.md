# macOS 长章切段时 WebKit 终止进程

2026-12-28，TaleTwill 0.3.2，Apple Silicon，Wry 0.57.1，objc2 0.6.5，Release 使用 panic abort。

## 现象与定位

正式包播放长章时在 Tokio 工作线程收到 SIGABRT。macOS 诊断报告的偏移落在 WebKit 自定义协议响应的 didFinish 附近。脱敏日志里的 line 225 对应 Rust 的 panic_nounwind，不是播放器行号。

用同版本 Wry 和 Tao 创建原生窗口，在后台线程响应并交错取消请求。调试器捕获 Objective-C 异常 `This task has already been stopped`，无调试器时在 url_scheme_handler.rs 的 didFinish 包装闭包重现 panic_cannot_unwind，退出码 134。该复现不需要语音模型或音频解码。Wry 在每次回调之前校验任务，WebKit 主线程仍可能在校验和回调之间停止任务。Release 不能依赖跨语言异常展开或 Rust catch_unwind 恢复。

## 修复和回归

[共享协议入口](../../../src-tauri/src/audio_protocol.rs)在后台解析授权标识、读取文件、处理 Range，macOS 将整次响应派发至主线程，与取消回调串行。事件循环关闭时放弃派发，不回退至工作线程。正文和音色试听共用入口，其他系统维持原调度。

在 Mac 的 src-tauri 目录运行 `cargo run --release --example audio_cancel`。该[原生用例](../../../src-tauri/examples/audio_cancel.rs)使用独立窗口与合成字节，执行 500 批并发请求和取消，再核对最后一次完整响应。不能只用浏览器模拟或只跑 Debug。另用候选包导入本地长章，覆盖边合成边听、暂停恢复、跨段与自然听完。复查 PostHog 的开播、里程碑、章末和下次启动的 panic 恢复事件。压力通过只能覆盖本次时序，不能排除其他退出原因。
