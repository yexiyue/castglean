# 桌面开发启动与 Vite 依赖扫描

2026-12-10，macOS 26.6.2，Vite 8.3.5，工作区和 Cargo `target` 位于 USB 外置 APFS 卷。

Vite 默认从项目中的 HTML 文件发现预构建入口。应用工作区此次匹配了 233 个 HTML 文件，其中 226 个是 `src-tauri/target/doc` 里的 Rust 文档。进程采样显示 Vite 在等待文件读取和目录遍历，Cargo 也在等待读取构建指纹。`server.watch.ignored` 管理文件监听，依赖发现有自己的入口配置。[Vite 依赖优化文档](https://vite.dev/config/dep-optimization-options#optimizedeps-entries)

应用的 `optimizeDeps.entries` 显式使用 `index.html`，保留 `@base-ui/react/tabs` 和 `@lobehub/icons` 的预构建配置。浏览器验收夹具继续通过自己的入口配置纳入测试组件，并使用隔离缓存。[应用配置](../../../vite.config.ts) · [夹具服务](../../../tests/helpers/serve-fixtures.mjs)

启动诊断分别记录开始执行 `pnpm tauri dev`、Vite 开始监听、依赖扫描完成、Cargo 完成及 macOS 报告主窗口可见的时间。默认入口的复现中，Vite 自报 41.8 秒就绪，依赖扫描到开始打包间隔约 70 秒。限定入口的实测中，日志只列出 `index.html`，扫描耗时 8.7 秒，Vite 自报 109.2 秒就绪。两轮外置卷的 I/O 延迟不同，采用同一缓存条件重复测量前，不能据此估算端到端加速幅度。

修改后的第一次启动完成 Vite 预构建和 Cargo 检查。Gatekeeper 报告扫描结束后，原生进程的重复采样仍停在 `_dyld_start`。保留缓存重跑时，Vite 确认缓存有效并跳过预构建，Cargo 用时 17.5 秒，原生进程再次停在 `_dyld_start`。两次都在主窗口出现前结束，第二次按用户准备重启 Mac 的决定收尾。重启后仍需验证从命令启动到窗口可见的耗时，以及外置卷延迟是否持续。
