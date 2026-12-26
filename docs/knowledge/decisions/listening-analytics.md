# 设备来源与收听漏斗

2026-12-26，CastGlean 桌面 0.2.0 候选阶段，macOS 与 Windows。

同一 PostHog 项目中，WebView 页面访问覆盖的匿名安装多于 Rust 启动事件。WebView 的系统标记可能是兼容版本，宿主仅能证明收到上报的子集。设备分布以安装为单位，操作系统可合并两端观测，具体系统版本、设备型号和架构单列宿主覆盖。计算能力取[路由探测](../../../src-tauri/src/tts_routing/hardware.rs)，实际运行设备取合成单元事件。不要用 macOS 平台名推断 Metal，也不要用 CPU 回退推断没有独显。

旧激活漏斗要求下载模型早于导入，会丢掉已有模型的路径。按安装分别度量产出与播放。普通媒体等待播放承诺兑现，切播等待候选接管，暂停恢复和片段间缓冲沿用原次开播。跳转后也可自然到达章末，因此另看累计播放分钟。手动标记与试听不计。

整机型号仅读取 macOS 的 `hw.model` 或 Windows BIOS 的 `SystemProductName`。Windows 上避免按 SMBIOS 字符串位置解析，遇到非法编码时跳过某个字符串可能造成后续索引偏移。CPU 品牌复用宿主探测。先去掉 Intel 型号里的频率后缀，再过滤可疑邮箱或路径，保留含合法频率的处理器型号。见[上报字段与测试](../../../src-tauri/src/telemetry/device.rs)。

依据见[实时查询与自动化验证](../../../openspec/changes/measure-listening-activation/validation.md)。hog 默认可返回过期缓存，检查漏斗前使用强制刷新。旧版缺失的里程碑无法补算，观察窗口未成熟的分母不能纳入留存率。
