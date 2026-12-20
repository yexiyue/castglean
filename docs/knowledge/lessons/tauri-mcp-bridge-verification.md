# tauri-mcp 验证：连接前提与 html2canvas 截图伪影

日期：2026-11-14。适用：Windows + Tauri 2 + tauri-plugin-mcp-bridge 0.13.2 + tauri-mcp CLI。

## 2026-12-20 开发配置与发行包隔离

在 macOS 26.6.2 回读 0.1.0-rc.16 的两平台更新包时，主程序都含有 `plugin:mcp-bridge|` 命令权限字符串。仅以 `debug_assertions` 限制插件注册仍会把默认 capability 打进包。权限字符串本身不能证明插件启动或端口开放。

从 0.1.0 起将下文两个配置移到[开发配置](../../../src-tauri/tauri.mcp.conf.json)，同时启用可选 Cargo 依赖。默认构建与 Windows 的 `cuda-worker` 特性均不引入插件。显式列出 capability 时也要保留 `windows-frame`，避免开发窗口丢失 Windows 原生贴靠权限。

用相同前端产物分别构建两种 arm64 调试包。开发窗口能通过回环连接执行页面命令。常规窗口没有 TCP 监听，主程序未查到桥命令和插件实现标记。两种窗口都能从隔离目录读出 22 条官方音色。发布配置由[发行测试](../../../.github/scripts/test_desktop_release.py)约束，实物验证范围见[发行记录](../../../openspec/changes/release-desktop-app/validation.md)。

## 2026-11-14 Windows 连接前提

症状：`driver-session status` 返回 `connected: true`，窗口枚举（原生 API）正常，但 `webview-execute-js`、`read-logs`、截图等**全部** webview 侧命令 2s 超时。

当时的开发窗口缺少以下两处配置。现在通过 `pnpm desktop:dev` 同时加载。

1. `app.withGlobalTauri: true` — 插件的 `bridge.js` 靠 `window.__TAURI__` 工作，缺失时 `waitForTauri` 每 50ms 无限轮询，页面侧永不就绪。
2. capability 中的 `mcp-bridge:default` — 插件自带权限集（含 `allow-script-result` 等 13 项）。Windows 上 `execute-js` 走「eval + 页面内 `invoke('plugin:mcp-bridge|script_result')` 回传」路线，无授权时结果被 Tauri ACL 拒绝，表现同样是超时。

只补其一会误判为「修复无效」。判断依据：插件源码 `bridge.js` 的 `waitForTauri` 与 `execute_js.rs` 的 `eval_with_ipc_callback`（cargo registry 缓存内可读）。

## html2canvas 截图伪影

`tauri-mcp webview-screenshot` 走页面自绘（html2canvas / Screen Capture API），对 **input 占位文字**渲染失真（文字上半截被切、顶部出现残影）。曾误判为真实缺陷：DOM 测量（`scrollHeight == clientHeight`、无溢出）显示正常。用 Win32 `PrintWindow`（`PW_RENDERFULLCONTENT`，不抢焦点、不动层级）做系统级对照后确认渲染无缺陷。像素级视觉判断不能只信 html2canvas 通道；伪影特征是裁切/错位集中在输入框内部文字。

## 验证边界

桥接功能（execute-js/截图/日志）已在真实桌面验证；`manage-window` 只有 list/info/resize，无 focus 动作；后台置窗截图用 PowerShell `PrintWindow`。用户正在使用机器时不要用 `AppActivate` 抢焦点。
