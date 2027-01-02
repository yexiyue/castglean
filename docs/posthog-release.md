# 桌面发版与 PostHog

[发版工作流](../.github/workflows/desktop-release.yml)处理新建的正式和 RC 标签。只有通过 `plan` 的版本、提交历史与发行说明检查后，才进入专用环境。这里不配置客户端异常采集，也不负责上传原生调试符号。

## 接入条件

- GitHub 环境 `desktop-posthog-release` 仅允许 **标签** `v*`，不允许分支。由维护者配置部署限制并在 PostHog US 项目 `844644` 批准该仓库的 OIDC 信任，预设为 `environment=desktop-posthog-release`。授权 `error_tracking:write,annotation:write`，后者涵盖查重和回读。CI 不运行 `hog ci setup`，不需要个人 API 密钥。
- 2026-12-27，仓库更名后，PostHog 的受信工作负载需要同时匹配仓库 ID `1406473259` 和全名 `yexiyue/taletwill`。名称不匹配时 OIDC 登录会失败，构建可能继续但没有源码映射。更名后必须在相同环境、相同权限下核对并更新仓库名，再检查新构建输出的映射数量与提交。已打包的 WebView 无法事后补注入。
- 只有 `frontend` 和 `annotate` 两个任务申请 `id-token: write`，仅有仓库读取权限。签名环境、上传草稿和发布权限保持独立。两个任务会分别进入专用环境，配置人工审批时应考虑两次进入的时机。
- 桌面宿主和 WebView 只用构建期的公开项目令牌（`phc_`）及不含用户信息、查询串和片段的 HTTPS 采集地址。宿主不读取运行时的项目配置或通用 `POSTHOG_API_KEY`、`POSTHOG_HOST`。发布脚本在上传映射前拒绝非空的非项目令牌。
- 沿用仓库级公开变量 `VITE_PUBLIC_POSTHOG_KEY` 和 `VITE_PUBLIC_POSTHOG_HOST`。确认公开项目令牌属于上述项目，采集主机为美国区，留空默认使用 `https://us.i.posthog.com`。专用环境与两个签名环境须保持相同原始值，摘要会检查差异。hog 管理端使用 `https://us.posthog.com`。
- [脚本](../scripts/posthog-release.py)通过 npx 固定使用 hog 1.3.4。客户端与 CLI 都使用 `package.json` 的名称 `taletwill` 和不含 `v` 的版本。标签必须匹配，检出提交必须等于 `GITHUB_SHA`，hog 从 GitHub Actions 上下文取仓库和提交。版本不拼接平台、构建号或 SHA。

## 交付与恢复

1. Ubuntu 使用项目固定的 Node、pnpm 和锁文件构建一次 WebView。只有这次构建启用 Vite 隐藏映射。脚本将有相邻映射的 JS 与映射成对复制到临时目录，调用 `hog error-tracking process` 注入并上传。逐文件核对版本、chunk ID 和上传回执，接受已存在的同一符号集，不强制覆盖冲突。
2. 缺少公开项目令牌、OIDC 不可用、CLI 失败或回执不完整时，给出警告并保留原始 JS。所有路径都会清理映射。残留映射或引用、缺少入口、内容或配置摘要不一致会阻止打包。仅清理后的 `dist/` 成为 `webview` 构件。映射含前端源码，只允许发送到指定 PostHog 项目。
3. macOS、Windows 和 Linux 下载同一构件。仅在一次性签名检出目录中将 Tauri 的 `beforeBuildCommand` 从重新构建改为验摘要，避免覆盖已注入的 JS。草稿仅下载三个原生目标。日常开发和本地打包保持原流程。
4. `publish` 确认 GitHub 与云端发布状态后，`annotate` 回读 GitHub 的标签、发布状态、通道与 `publishedAt`。按项目范围及完整文本 `taletwill v<版本> (<完整提交>)` 查重，只在查无记录时创建。写后回读，超时也先回读。查询失败时不创建，不修改组织标注。构建阶段可能已创建错误追踪 release，它不能证明 GitHub 已发布。
5. 标注任务失败不阻塞发版。标注未确认时检查 Actions 警告和项目权限，可重跑标注任务。映射降级时该构建缺少可用的注入关联，不能靠给另一份 JS 补传映射恢复。不要替换已公开的安装包。

## 验证边界

2026-12-27 在完整 Vite 构建中，Rolldown 输出了一个没有相邻映射的运行时辅助文件。假设每个 JS 都有映射会让整批处理退回原始文件。只注入成对文件，运行时文件原样分发并参与整体摘要。详见[联调记录](../openspec/changes/operate-desktop-posthog/validation.md)。

运行 `python3 -B -m unittest discover -s .github/scripts -p test_posthog_release.py`。测试使用合成文件与模拟回执。另以 Vite 小样例和本机 hog 的 `--dry-run` 检查隐藏映射与命令参数。[0.2.0 正式发行](../openspec/changes/release-desktop-app/validation.md)已验证 GitHub OIDC、33 个分块上传、双平台打包和发布标注。线上异常还原仍待真实事件确认。

参考 [hog CLI 与 OIDC](https://posthog.com/docs/cli)、[源码映射](https://posthog.com/docs/error-tracking/upload-source-maps/cli)、[错误追踪版本](https://posthog.com/docs/error-tracking/releases)和[标注 API](https://posthog.com/docs/api/annotations)。

## 下载与首次收听

### 内部安装标记（2026-12-31）

桌面宿主、WebView、首启补报和错误报告的每个事件都带布尔属性 `is_internal`。开发机在「设置 → 通用设置」开启「标记为内部测试安装」，CI 与脚本化验收设置 `TALETWILL_ANALYTICS_INTERNAL=1`。看板过滤条件用 `is_internal != true`：旧事件没有该字段，用 `= false` 会排除全部历史数据。0.3.9 的克隆新图按正式渠道过滤，挡不住开发机，需追加该条件。设计见 [内部安装标记](knowledge/decisions/internal-install-marking.md)。

### v0.3.10 模型下载

[策略与断点复用](https://us.posthog.com/project/844644/insights/APRqi0pn)和[限流换源结果](https://us.posthog.com/project/844644/insights/E8w5ZN8t)加入「下载与首次收听」看板，分别为 18 和 19。按事件数统计，继承看板时间窗口，默认近 30 天。

产品分析和自动错误报告分别授权。产品分析按任务开始时的授权记录，撤销后不补发。仅使用宿主识别的模型和来源分类，不采集文件标识、自定义地址、路径、原始异常、凭据或文本。详见[来源策略](knowledge/decisions/download-sources.md)和[任务观测](../src-tauri/src/engine/resources/observation.rs)。

| 事件 | 触发和统计口径 |
| --- | --- |
| `download_source_rechecked` | 用户主动重新检测，记录策略类别。进入页面的自动探测不计入。 |
| `download_strategy_changed` | 引导或设置成功落盘且策略有变化。目录变更和回执重放不重复计数。`setup_endpoint_saved` 单独衡量首启。 |
| `model_prepare_started` | 注册有缺失文件的任务后一次。记录策略、模型和是否从暂停操作继续。 |
| `model_download_fallback` | 自动模式遇到限流并已切换主源，记录 `fallback_from` 和 `fallback_to`。同源重试不计。 |
| `model_prepare_completed` / `model_prepare_stopped` | 就绪或未完成。后者区分暂停、取消和失败。按策略、主源类别、耗时及平台汇总。进程意外退出可能缺少终态。 |
| `model_prepare_failed` | 独立错误报告，携带领域错误代码、主源类别及可选回退来源。探测失败时为 `unselected`。避免与产品分析的失败次数相加。 |

`continued` 表示用户操作，`resumed` 表示某次尝试基于有效断点获得新增覆盖。`platforms` 只统计观测到新增覆盖的候选平台。`platform_handoff` 要求同一文件的两次尝试来自不同命名平台，后一次有非零基线。不同文件并行、单纯切换焦点或主源限流不计。快照合并可能漏掉极短的尝试。分析应排除 `is_internal = true`，按版本和渠道区分。

[织声看板](https://us.posthog.com/project/844644/dashboard/2565735)分开看官网选择、桌面激活与更新。默认回看 30 天。官网的随机标识仅存在于同一标签页会话，桌面按已有随机安装标识去重。不要用两者相除估算同一批人的安装率。GitHub 资产下载计数还包含重试、自动更新和发布校验。

| 观察点 | 事件及口径 |
| --- | --- |
| 访问到下载 · 01–03 | 官网在 1 天内从 `website_page_viewed` 到 `website_download_clicked`。图 02 额外要求中间有 `website_demo_started`。图 03 区分菜单打开、查看说明、直达点击、菜单点击和下载页点击 |
| 试听 · 12–13 | `website_demo_link_clicked` 只代表从导航或首屏定位试听，直接滚动也能播放。`website_demo_play_requested` 区分播放或恢复、重试、点台词。实际开播、完成、失败和切换读法分别为 `website_demo_started`、`website_demo_completed`、`website_demo_failed`、`website_demo_mode_changed`。图 12 要求 1 天内依次访问、请求、开播和听完。图 13 也能看历史单步与 GitHub 链接点击，无法确认 Star |
| 首次收听 · 04、11 | 稳定版从 `app_launched` 且 `first_launch=true` 起 7 天内到 `listening_started`。图 04 还要求依序发生 `project_imported`、`synthesis_completed`。图 11 允许直接播放已有音频。首次指创建本地状态，从 0.3.1 开始提供，升级和重开引导不重复计数 |
| 初始设置 | 进入为 `setup_started`，单步跳过为 `setup_skipped`，正常完成为 `setup_completed`。0.3.2 后的开发版新增 `setup_skipped_all`，仅在宿主保存成功后记录，按 `first_run` 区分首次和重新引导 |
| 导入 · 05、10、16 | 1 天内从 `import_preview_ready` 到 `import_submitted` 再到宿主确认导入。失败按 `import_failed.stage` 区分预览、建档、读取草稿、提交。取消不计故障。图 05 按安装去重，可能跨次匹配。0.3.2 曾有提交与保存时间反转，详见[实机回归](knowledge/decisions/activation-funnels.md)。图 16 覆盖全部稳定版安装，从导入到合成再开播，限时 7 天 |
| 持续收听 · 06 | 从确认的正文播放到 `listening_milestone` 的 1、5 分钟，窗口 1 天。分钟在单次应用窗口内累计，允许跨书。单句试听和暂停恢复不增加开播 |
| 正文播放 · 17 | 章节和助手操作在实际提交收听请求时记录 `listening_chapter_selected`。失败按 `listening_playback_failed.reason` 区分请求、播放计划、媒体。批次启动后按播放方式计数，无法将每次开播反推到某个具体入口 |
| 历史与缺步 · 14–15 | 缺少渠道的桌面播放只列在图 14。图 15 汇总稳定版观察期内的启动缺失与旧版无首次标记。跨期运行、授权变化或丢报都可能影响结果，不从后续动作推算首次启动 |
| 设备和故障 | 开发版 `inference_acceleration_checked` 记录设备选择和回退。实际执行设备读合成事件的 `device`。错误报告可独立关闭，失败报告数不用于直接计算失败率 |
| 更新 | 按目标版本和系统对照发现、开始下载、下载完成、安装开始与重启成功。目标版本未知的检查失败单列 |

官网的首访提示与隐私页共用统计偏好，同意后才加载 SDK。首个浏览事件记在同意时所在的页面。忽略、拒绝和同意前的操作不进入漏斗，无法据此计算总访问量或同意率。对比首访提示上线前后的数据时，需考虑样本范围的变化。测试使用[本地拦截脚本](../website/scripts/stats.test.cjs)，不向生产项目注入测试事件。发布后新字段需等待真实使用数据。

在桌面初始设置或「设置 → 通用设置」关闭匿名使用分析后，不再发送后续使用事件。错误报告单独开关。0.3.1 之后的开发版新增[首启补报](data-format.md)、完整录音版本与助手章节播放的识别、导入建档与草稿失败分段，并限制 SDK 自动附加字段。正文确认、暂停和重试的验证见[激活链路验收](../openspec/changes/complete-activation-funnels/validation.md)。已发布版本无法补写历史事件。

## Rust 宿主故障排查

0.3.3 之后的开发版在有项目配置且开启「自动错误报告」时启用。调试构建、环境禁用、偏好不可用和没有匿名安装标识时不投递。使用分析独立控制设备选择事件、更新漏斗和播放行为。WebView 只投影受限字段，由宿主统一检查授权和投递。

1. 在 [Error Tracking](https://us.posthog.com/project/844644/error_tracking) 按来源筛选 `source=rust_host` 或 `source=web_frontend`，并指定目标 `app_version`、`channel`。查看单次异常的 `fault`、`stage`、`reason` 和 `report_id`。宿主按代码位置或故障阶段与原因生成指纹。前端保留 JS 异常栈分组。
2. 在 [Logs](https://us.posthog.com/project/844644/logs) 查服务 `taletwill`，按日志属性 `report_id` 找同次记录。普通 WARN 仅有日志。普通 ERROR 由 Rust 模块与源码行定位。受控故障使用业务分类。日志不传安装标识，两个目的地独立投递，允许单边缺失。
3. CUDA 开关与已安装运行库自检失败查 `cuda_runtime_prepare_failed`。主动操作带 `requested_enabled`，自动探测带 `readiness_check=true`。初检未发现兼容设备或缺少系统运行库属于正常状态。先看 `stage` 和 `reason`，再看下表中当时可用的字段。缺失表示没有测到。

| 阶段 | 核对字段及含义 |
| --- | --- |
| admission、driver | 更新冲突、查询异常、计算能力不匹配、驱动过旧。已知版本记录 `driver_major` 和 `driver_minor` |
| runtime | 系统运行库缺失。应用不下载运行库 |
| worker、probe | 启动、管道、超时、协议、设备目录。可用时记录 `worker_exit_code`、`probe_succeeded` |
| cudnn | 可选进程自检失败。普通 CUDA 仍可用，系统未安装 cuDNN 不记异常 |
| preference | 本地开关写入或删除失败，可用时记录 `os_error_code` |

### 覆盖范围与查找方式

| 出口 | Error Tracking 与 Logs 中的标识 | 边界 |
| --- | --- | --- |
| WebView | `frontend_error`，按 `category`、`error_type` 与路由模板查找 | 脚本、未处理 Promise、渲染、路由、播放、录音、克隆、导入、资源订阅与助手。异常最多附 8 个匹配已注入资源的 JS 帧，仅含分块 ID、行列号和固定元数据。无匹配时只保留脱敏行列号 |
| IPC 与订阅 | `ipc_failed`、`subscription_failed` | `stage` 是已注册的命令或事件名。工程、导入、设置、模型、会话等按拒绝码分类，无参数和原始错误。Tauri 插件自有 IPC 不经过 Specta |
| 媒体协议 | `audio_protocol_failed` | 章节和音色音频共用，服务端错误才报，清理后 404 和无效 Range 不报。用本机随机标识合并一次加载的多个 5xx 和播放器异常，保留最近 32 个失败标识，重新加载单独计数 |
| 运行中断 | `webview_interrupted`、`app_exit_unconfirmed` | macOS 内容进程终止进入异常和日志。Windows 与 Linux 前台连续 3 次探测无响应、下次启动发现未确认退出都只记 WARN。退出标记不等同于崩溃 |
| 启动 | `startup_failed`，按 `stage` 区分 storage、data_owner、database、llm 和其他初始化步骤 | 初始化应用状态前只读已保存的有效偏好，首次启动尚无身份时不能上报 |
| 助手、章节分析、LLM 连接 | `assistant_run_failed`、`chapter_analysis_failed`、`llm_request_failed` | 助手直接分析以最终提交的任务状态为准。取消不报，工具内部独立失败在工具边界处理 |
| 资源、引擎与合成 | `model_prepare_failed`、`engine_load_failed`、`synthesis_failed`、`model_verify_failed`、`engine_thread_unavailable` | CUDA 运行期看 `device=cuda`，按 `worker`、`load`、`synthesis` 等阶段查看原因。子进程异常退出可带 `worker_exit_code` |
| 音色、章节、批量朗读与导出 | `voice_design_failed`、`voice_audition_failed`、`voice_transfer_failed`、`chapter_execution_failed`、`batch_interrupted`、`chapter_export_failed` 等 | 音色导入按任务报告磁盘、I/O 和服务不可用。批量朗读不为已报告的分析或生成终态重复建单 |
| 更新、panic | `desktop_update_failed`、`app_panic_recovered` | 重启后仍运行原版本记作 `install/version_unchanged`。panic 依赖下次启动匹配授权与安装范围 |
| 其他宿主 tracing | 显式静态名称，或 `rust_host_error`、`rust_host_warning`，带模块与源码行 | WARN 仅进 Logs。排除前端、第三方库、遥测自身、panic 钩子和已有专门报告的信号 |

命名业务错误、异常和日志来自同一份受限字段，使用相同的 `report_id`。用户撤权或切换身份时清空对应队列，取消尚未完成的请求。服务端已接收的记录无法撤回。原始错误、动态日志字段、任意模型名、正文、音频、路径和凭据不上传。诊断服务的 HTTP 拒收与网络失败只写本地 `diagnostic_rejected`、`diagnostic_unreachable`，可按 `sink` 区分目的地。

生成的命令在共享入口检查拒绝。专报命令到达宿主前的可识别传输故障仍走 IPC 诊断。对同一 Promise 直接去重，对继续冒泡的同一对象或已知 IPC 字符串错误码使用 1 秒窗口。新命令调用独立记录。异步转抛过晚可能重复，窗口内其他代码独立抛出同一字符串可能被合并。

预期的输入校验、用户取消和历史状态重读不生成异常。无法可靠区分的自由文本、IPC 本身失联、未再次启动或日志目录不可写时，远端可能没有记录。队列拥塞、离线及进程快速退出也可能丢失报告。排查历史版本须使用对应安装的「设置 → 关于 → 导出诊断信息」。

[异常投递约定](https://posthog.com/docs/error-tracking/installation/manual)和 [OTLP HTTP 接入](https://posthog.com/docs/logs/installation/rust)分别对应现有项目的 `/capture/` 与 `/i/v1/logs`。请使用隔离项目验收入库，逐项核查授权开关、分组及明细。不要向生产项目制造故障。

### 线上稳定性规则

2026-12-29 更新[稳定性看板](https://us.posthog.com/project/844644/dashboard/2562425)中前端、模型准备两个明细及下列两个告警查询。均为滚动一小时，命名事件和对应异常按 `report_id` 去重，无该字段的历史记录按事件 UUID 计数。各组独立判定，勿把播放行为、前端媒体异常和宿主协议故障的计数相加作为受影响人数。

- [前端、模型、播放和宿主](https://us.posthog.com/project/844644/insights/RVrym5hl)每组 2 次。前端按类别和异常类型，模型按后端和原因，其他宿主故障按故障、阶段、原因及可用行号分组，包括 CUDA 和 IPC。
- [合成、引擎、分析、助手和大模型](https://us.posthog.com/project/844644/insights/dea0EJM6)每组 3 次。合成和引擎按后端，其余按错误码。
- [panic 恢复](https://us.posthog.com/project/844644/insights/xjQIrPIN)保持每版本 1 次。未确认退出和探测超时不进入崩溃统计。

### v0.3.7 检测与试听

旧版使用分析开启时，Windows 和 Linux 的 `cuda_status_checked` 记录状态查询结果，包括设置页自动查询和重新检测，不能作为人工点击数。查看 `kind`、`enabled`、`cudnn`。开关操作的 `cuda_preference_result` 另带成功时的 `status` 对象。只有 `cudnn=ready` 表示可选进程自检通过，开关成功不能证明推理成功。音色中心的 `voice_audition_failed` 由错误报告开关控制，按 `backend`、`device`、`stage`、`reason` 区分。早期版本的同名 tracing 异常缺少这些信息。

## 收听恢复（v0.3.8）

按应用版本、平台和同一时间窗口分组。匿名安装数用 distinct_id 去重，不能与网页会话合并。下列查询供发布后在项目 844644 复核，尚未写入线上看板。

```sql
SELECT event, properties.backend, properties.device, properties.voice_source,
       count() AS calls, uniqExact(properties.operation_id) AS operations,
       median(toFloat64OrNull(toString(properties.rtf))) AS median_rtf
FROM events
WHERE timestamp >= now() - INTERVAL 7 DAY
  AND event IN ('voice_audition_started','voice_audition_completed')
GROUP BY 1,2,3,4
```

试听开始和成功使用一次随机操作标识。成功须完成音频保存。RTF 为合成耗时除以音频时长，等待和加载单列。启动减成功包含取消和可能未到达的事件，不能据此断言推理失败。按错误授权单独核对 voice_audition_failed 的 stage、backend、device、reason。

```sql
SELECT event, properties.reason, properties.action, properties.outcome,
       count() AS events_total, uniqExact(distinct_id) AS installations,
       uniqExact(properties.operation_id) AS operations
FROM events
WHERE timestamp >= now() - INTERVAL 7 DAY
  AND event IN ('listening_preflight_completed','automatic_cast_completed',
                'automatic_cast_failed','listening_chapter_failed',
                'listening_preparation_finished','listening_recovery_selected',
                'project_import_result','project_imported','listening_started')
GROUP BY 1,2,3,4
```

预检、选角、章节失败与准备结束共用一次队列执行的随机标识，重试另起一次。准备结束按 ready_count、failed_count、cancelled、resuming_analysis 区分结果。恢复按钮只记录枚举，不用项目或章节标识串联会话。播放成功看 listening_started。错误日志中 llm_transport_failed 的 HTTP 状态、重试次数、是否即将重试和请求体 KiB 桶仅用于故障定位。

选角事件中，ready_model_count 统计就绪模型，preset_count 和 library_count 分别统计预置和音色库候选。target_count 是本次目标数，assigned_count 仅含实际更改的绑定，fallback_count 是其中使用旁白代读的数量。成功且零更改可以表示沿用原绑定。失败时若尚未读到候选池，计数默认为零，需结合 reason 判断。

导入提交、宿主确认及首次项目导入分开统计。project_import_result 的 committed、replayed、failed、cancelled 覆盖每次到达宿主的确认结果，只有首次提交产生 project_imported。同一指令回放、采集授权变化或事件丢失都可能造成计数差异。历史 5 次提交和 4 次首次成功不足以证明一次导入失败。

## 听声克隆与辅助模型（v0.3.9）

[音色克隆与声音创作](https://us.posthog.com/project/844644/dashboard/2564640)沿用原有 4 张图，新增以下 6 张。新图限定近 30 天、正式渠道、桌面端、分析协议 2 和非空匿名安装标识。窗口漏斗按事件发生时间计算，精度到秒。安装数不能代表人数。同一安装可能跨草稿、跨音色，含尚未满观察期的安装。没有新版本样本时不推断失败率。

| 问题 | 事件与读法 |
| --- | --- |
| [引导推荐有没有用](https://us.posthog.com/project/844644/insights/MrWRSueB) | 首次设置中每个展示的辅助模型记录一次 `setup_auxiliary_model_viewed`，区分已有资源。用户确认且宿主返回 Started 才记 `setup_auxiliary_model_requested`。全入口 `model_prepare_completed` 单列。准备失败属于独立错误报告授权。 |
| [在哪一步停止](https://us.posthog.com/project/844644/insights/lv9jJ0mL) | 24 小时内依次打开小窗、启动录制、成功暂存、带片段交回、录音作为默认参考入库。对应 `voice_listen_window_result`、`voice_listen_started`、`voice_listen_result`、`voice_listen_handoff` 和 `voice_created`。用文件作为默认参考的混合批次不计入最后一步。 |
| [哪些设备或模式容易中断](https://us.posthog.com/project/844644/insights/pfQ9kdiQ) | 区分电脑输出和麦克风，智能或手动按起始选择统计。录制成功指已加入临时草稿。主动放弃、采集失败、打开失败和 `voice_clone_save_blocked` 分列。partial 表示主音色已有回执。 |
| [人声提取和转写是否可用](https://us.posthog.com/project/844644/insights/KNmQiwnk) | `voice_isolation_result` 以人声暂存为准。已进入推理的 `voice_reference_transcription_result` 区分首选可用模型和实际返回模型，分开统计空文本和失败。无模型不计推理失败。转写成功无法证明准确率。 |
| [试听结果有没有播放](https://us.posthog.com/project/844644/insights/RtH6clct) | `voice_clone_preview_requested/completed/failed/played` 按操作计数。取消计入 failed 事件的 cancelled 档。实际播放且宿主确认后才记一次开播。生成耗时仅统计成功项。 |
| [保存后是否用于书籍](https://us.posthog.com/project/844644/insights/vinHv7dL) | 7 天内依次保存、绑定、提交正文合成结果、实际开播。沿用宿主的本地归因。完整观察期的持续收听率仍看原有成熟队列。 |

采集、分离、转写沿用[宿主授权](../src-tauri/src/telemetry.rs)。异步操作持有开始时的撤销令牌，入队时与当前授权一起检查。小窗没有分析发送权限。引导与主窗通过[严格字段校验](../src/lib/clone-analytics.ts)和单次传输上报。关闭后不补传。禁止用生产事件模拟转化。

## 推理性能

开发版从[桌面引擎接入](knowledge/decisions/gpu-inference-metrics.md)开始记录。仅在产品分析授权下采集。按匿名安装去重，执行期间撤销授权后即使重新打开也不补发旧任务的性能事件。只上报白名单模型、设备、版本和耗时等维度，不含正文、音色标识、音频、路径或原始异常。

| 事件 | 统计口径 |
| --- | --- |
| `synthesis_completed` | 每个已提交的章节单元一次，沿用原事件。按 `char_bucket` 比较相近长度。 |
| `chapter_inference_failed` | 设备加载、合成或写入失败，按 `stage` 区分。 |
| `voice_audition_started`、`voice_audition_completed`、`audition_inference_failed`、`voice_audition_cancelled` | 试听任务。取消单列，不能与故障诊断事件相加。 |
| `inference_acceleration_checked` | 首次检测、重新检测或成功保存选择，按 `trigger` 区分。缓存读取不重复记录。包含各后端检查状态、`elapsed_ms`、宿主首选 `device` 和 `fallback_reason`。 |

`device_preference` 表示操作开始时的全局偏好，自动为 `auto`。检测事件的设备是全局首选。合成事件的设备是任务目标，可能受模型能力、试听单次选择和冻结计划影响。仅使用成功事件统计实际生成。首次检测未获授权时不补发。

`engine_rev` 为构建锁定中的引擎提交前 12 位，独立 CUDA 组件使用其自身版本。按 `backend`、`model_code`、`device` 和 `cold_load` 拆分。ROCm 带已检测的架构与显存分档。冷加载指本次需加载引擎，不能推出磁盘缓存状态。RTF 为合成耗时除以生成的音频时长，≤1 表示合成达到实时速度，另看加载耗时和试听排队时间。章节 `duration_ms` 还包括写盘等工作。

`first_pcm_ms` 从开始调用合成到宿主取得第一段有效 PCM。按 `pcm_delivery` 分开看，`local_stream` 是本地首块，`worker_unit` 是独立程序返回完整单元的时间。这个指标不包含播放设备延迟，不能当作用户实际听到声音的时间。

在仓库根目录运行下面的只读查询。默认最近 14 天，限定 stable、明确非内部安装且有版本标记的样本。分别查看样本数和安装数，高频安装会影响按事件统计的分位数。无结果时先核对构建是否已发布、事件是否入库和授权覆盖。

```sh
hog query run - < scripts/posthog/acceleration.hogql
hog query run - < scripts/posthog/inference.hogql
hog query run - < scripts/posthog/inference-outcomes.hogql
```

### Windows 组件安装

仅在分析授权有效时记录 `inference_component_result`。按组件、实际引擎修订、操作、结果、耗时和下载字节聚合。安装、更新、修复共用 install，移除为 remove。v0.3.14 起按 `component_stage` 标识安装停止时的步骤。结果区分暂停、取消、下载、摘要校验、解包、存储、无可用独显、架构不支持、驱动、运行库、超时和自检失败。`download_bytes` 累计网络载荷，`cache_bytes` 为验证复用的完整归档，`resumed_bytes` 为最终通过校验的续传前缀，`installed_reuse_bytes` 为从现有安装复用的归档等效大小，均以字节计。旧版缺失字段保留空值。事件不含文件路径、下载链接、正文或显卡标识。见[组件查询](../scripts/posthog/components.hogql)。
