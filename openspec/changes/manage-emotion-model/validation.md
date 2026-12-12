# 文本分析模型资源验证

2026-12-12，Windows 11 x64，CastGlean develop 3ae2aad 加本地变更，TaleChime 0812961，Rust 1.98.1。

## 下载复用

在「模型中心 → 文本分析」选择 Liudev RoBERTa。查看模型或验证不会发起下载。确认准备时，由[模型任务](../../../src-tauri/src/engine/resources.rs)使用当前设置和固定的[三个文件](../../../crates/emotion/src/files.rs)，通过 TaleChime 按文件准备。UI 不接触令牌或文件传输，推理包不创建网络客户端或缓存。用户可通过原有存储设置切换下载源和共享缓存。

| [宿主用例](../../../src-tauri/src/engine/emotion.rs) | Windows 结果 |
| --- | --- |
| 空缓存、非法模型名与同大小损坏 | 空缓存待下载 409,630,841 字节，Windows 峰值预检 819,261,682 字节。非法型号被拒绝。缺文件验证失败，未创建快照。错误摘要不计入就绪。 |
| 任务隔离 | 重启后只在对应缓存恢复暂停，活动数为零。资源快照可见，语音路由中不存在。 |
| 共享缓存边界 | 指向 Hub 外部的 blob 目录和锁目录均被拒绝。 |
| 固定真实权重、本地 HTTP Hub | 预放分词器与权重，将配置替换成同大小错误内容。盘点为 2/3。确认后删除隔离缓存内的分词器，仅向本地端点请求配置的 HEAD 和 GET，进度为 2,296 字节。服务退出后，新计划只列分词器 439,125 字节，指纹已变化。离线放回分词器后计划为 0 字节，CPU 加载成功。 |

为真实权重用例指定含固定快照的 `CASTGLEAN_EMOTION_DIR`，在 `src-tauri` 中运行 `cargo test --locked --lib engine::emotion:: -- --include-ignored`。测试使用隔离缓存，不操作用户的 Hub 目录。普通测试跳过真实模型用例。独立推理与性能数据见[本地分类验证](../add-local-emotion-inference/validation.md)。

## 回归与环境

- 独立包格式、严格 Clippy、严格 rustdoc、4 项离线单测、1 项文档测试和 1 项显式本地模型测试通过。
- 宿主格式和严格 rustdoc 通过。串行库测试 584 项通过、14 项默认忽略，其中引擎 46 项通过、2 项忽略。另行显式运行上述 4 项情绪资源用例，全部通过。并行全量测试曾出现一次诊断导出日志断言失败，单独运行及全量串行复验均通过。
- 本机直接运行 Windows 库测试程序遇到 `0xc0000139`。给临时副本嵌入已有的 [Common Controls v6 清单](../../../src-tauri/windows-test.manifest) 后运行。AI 事件录制对比受检出时 CRLF 影响，按 Git 中的 LF 对比通过，测试后已还原检出的原始字节。未改测试预期或构建配置。
- 宿主 `cargo clippy --locked --all-targets` 通过，有一处既有 `large_enum_variant` 警告。加 `-D warnings` 会在 `src-tauri/src/chapter_audio/execution.rs` 的 `LoadedModel` 失败。在独立导出的 3ae2aad 源码中使用同一工具链及 TaleChime 依赖复现。
- 前端 TypeScript、改动源码的 Biome 检查、边界检查、Lingui 严格编译与 8 项 Vitest 通过。另有旧 Tailwind 探针在 Windows 找不到无扩展名的 Biome 启动器，临时改用同版本 `biome.exe` 复测通过，原探针未改。
- Edge 模拟宿主 27 项回归通过。[新增用例](../../../e2e/settings/emotion-model.spec.mjs)覆盖单一订阅、切换分类、搜索、下载确认、取消、暂停、继续、验证及音色过滤。切换缓存后，旧目录的迟到快照被丢弃，仅修改镜像不触发整库重扫。已就绪文件移除后验证失败可重新准备，读取失败的未知体积不显示为 0 B。检查了 1024×680 中文浅色与 720×580 英文深色的列表和详情。

## 边界

本轮未在原生桌面窗口用公网源下载整个模型，未实测 Liudev 权重的跨进程分片续传或其他平台。Unix 快照链接越界用例在 Windows 不运行。检查固定依赖发现，TaleChime 0812961 对摘要错误的缓存强制刷新，hf-hub 52fc24b 在强制刷新时清除该文件的旧断点。修复损坏文件时暂停再继续可能从头下载该文件。没有把标签映射成 TTS 风格指令，章节朗读行为不变。权重未随仓库或安装包分发，分发许可仍需核实。
