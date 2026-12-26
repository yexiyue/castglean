# 收听与设备分析

2026-12-26，CastGlean 0.2.0-rc.6 之后的开发工作区。使用仓库配置指向的 PostHog 项目，通过 hog CLI 获取事件分布、看板定义和强制刷新后的查询结果。未写入合成测试事件，未导出安装 ID。

## 线上基线

[原产品看板](https://us.posthog.com/project/844644/dashboard/2558194)保留原有 8 项分析。新建[设备、激活与收听留存](https://us.posthog.com/project/844644/dashboard/2562172)，14 项强制刷新均成功。查看近 30 天的窗口，实际仅 12 月 25 至 26 日有事件。样本很小，旧事件缺少可靠的开发环境标记，不能推断整体用户结构。

| 指标 | 本次查询 | 解读 |
| --- | --- | --- |
| 页面到访 | 8 个安装 | Windows、macOS 各 4 个。按匿名安装去重，重装或换机可能重复 |
| 宿主启动 | 4 个安装 | 都是 Windows x86_64，候选版本 rc.3 至 rc.6 各一个。其余安装缺少宿主启动，原因未确定 |
| 引导 | 2 → 2 → 2 → 1 → 1 | 进入、环境、模型、LLM、完成。29 次进入来自两个安装，按次数会高估规模 |
| 旧制作漏斗 | 4 → 0 → 0 → 0 → 0 | 要求启动后准备模型再导入，无法覆盖使用已有模型的路径 |
| [到访到产出](https://us.posthog.com/project/844644/insights/RimdzMfB) | 8 → 1 → 1 | 7 天内按安装依次到访、导入、产出至少一段。该安装选择单音色，没有观察到导出 |
| [合成性能](https://us.posthog.com/project/844644/insights/QK3BMmK0) | 31 段，约 10.5 分钟 | 仅一个安装，Windows CPU 上使用 MOSS，RTF 中位数 0.479，P95 为 0.514 |
| 跨日活跃 | 1 个安装 | 两个自然日都有活动。旧版缺少实际开播，无法算收听留存 |

## 事件与口径

- 宿主和前端沿用随机安装 ID。新增 `analytics_schema=2`，前端补上应用版本。开发调试窗口、测试夹具不发正式事件，产品与错误开关独立。历史记录不回填。
- `device_profiled` 在开启使用分析且宿主配置有效的启动中异步报告。系统、架构、版本、渠道来自宿主，`os_version` 在 macOS 取系统产品版本，在 Windows 取主版本与内部版本号。`hardware_model` 取厂商产品型号。Windows 仅读 BIOS 的 `SystemProductName`，读取失败留空。`cpu_model` 复用路由探测的 CPU 品牌并移除 Intel 频率后缀。`gpu_model` 只取路由识别到的 NVIDIA GPU 或 Apple SoC，CPU 回退时为空。不能由空值断言机器没有显卡。内存、显存分为不足 8、8–15、16–31、32–63、64 以上 GiB 和未知。检测能力看 `accelerator` 与 `compute_tier`，实际合成使用 `synthesis_completed.device`。
- `listening_batch_accepted` 在新批次落库后记录，重复回执不计。记录模式、是否请求播放、助手入口和章节数档位。`listening_chapter_ready` 区分复用，`listening_chapter_failed` 使用固定错误分类。队列操作由 `listening_queue_opened`、`listening_queue_action` 和 `listening_queue_result` 记录，成功表示操作受理。
- `listening_chapter_selected` 记录目录、队列、切章键入口。媒体开始或静音候选完成接管后才发 `listening_started`。同章换片段、暂停恢复、自动补缓冲不重复。单句试听不计。`listening_buffering` 记录等待后续片段，`listening_playback_failed` 区分计划与媒体失败。`listening_finished` 表示到达自然章末，可包含快进，不代表听完每一秒。手动标记走 `listening_history_changed`。
- `listening_milestone` 仅在本窗口累计有效播放约 1、5、15 分钟时各发送一次，跨章节累加，排除跳转、人工静音停顿、系统挂起与撤回前累积。使用相邻媒体进度和单调时钟估算，长时间后台节流会低估。没有持续心跳或播放位置上报。
- `listening_ahead_changed`、`listening_timer_set`、`listening_cleanup` 分别记录预生成设置、定时类型与是否停制作、清理范围与结果。新增属性不含工程、书名、章节标识、音频、原文、文件名或序列号。
- 设备表按最近观测去重。漏斗的 1 天或 7 天是转化窗口，按安装允许跨书串联。次日和第 7 日留存按首次观测开播日分组，分母仅含对应自然日已结束的安装。设备、播放、留存指标等待新版安装真实使用。

## 复查

先核对 `hog whoami` 当前项目，再执行以下命令。默认缓存可能过期，强制刷新后检查每个 insight 的 error 和 result。

```sh
hog api call dashboard-insights-run '{"id":2562172,"refresh":"force_blocking","max_result_chars":100000}'
hog query run "SELECT event,uniqExact(distinct_id),count() FROM events WHERE timestamp >= now() - INTERVAL 30 DAY AND properties.analytics_schema = 2 GROUP BY event ORDER BY 3 DESC"
```

## 本地验收

- Rust 库测试串行 818 项通过，36 项跳过。包含 macOS 实机系统产品型号、CPU 与系统版本读取、字段过滤、分档和撤回采集。格式、Clippy 和 rustdoc 通过。
- 前端 46 组 235 项单测通过，包含模拟 SDK 的两类开关、调试与夹具禁用、路径与异常原文清除、切换身份丢弃待发记录、关闭后重置时长、队列受理和跳播过滤。生产构建、类型检查和 lint 通过。Vite 仍提示部分分块超过 500 kB。
- Playwright 80 项相关回归及 1 项独立埋点验证通过，覆盖中英文、小窗口、亮暗主题、媒体切换和隐私开关。独立测试拦截应用事件，确认试听、同章多片段与暂停恢复合计只有一次开播和一次章末，静音停顿不计时，载荷不含章节标识。
- 已校验 Windows 目标依赖解析，未在 Windows 编译或真机复核型号探测，未发送本地设备或模拟用户数据到线上。发行后需验证两端上报覆盖、首批硬件数据和留存观察窗口。
