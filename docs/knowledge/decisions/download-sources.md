# 匿名下载与限流回退

2026-12-31，适用于 v0.3.10。[统一下载策略](../../../openspec/changes/unify-download-strategy/design.md)取代早期的地址加开关方案。

## 2026-12-31 统一下载策略

向导曾把一次检测结果保存为固定地址，另一个开关又允许从其他平台下载。用户无法根据下拉框判断请求范围。现在只有一项[持久选择](../../data-format.md#引擎设置-enginejson-v2)，向导和存储管理都调用 [Rust 来源模块](../../../src-tauri/src/download_sources.rs)。设备预检不请求下载站点。

| 选择 | 检测与下载范围 | 主源限流 |
| --- | --- | --- |
| 自动选择 | 官方、.com 和通过样本的 .net，匹配文件可访问已核验平台 | 同次检测中另选一次，优先官方 |
| 仅官方 | Hugging Face 及其关联存储 | 提示检查下载源 |
| 指定镜像 | .com、.net、Beta 三选一及其关联存储 | 保持选择 |
| 自定义地址 | 合法基地址及其关联存储，即使输入与内置地址相同 | 保持选择 |

新安装默认自动。首启展示本次结果，展开才查看详情。继续和侧栏跳转共用保存逻辑，跳过丢弃草稿。存储管理可重新检测，来源和目录共同保存或放弃。两处都忽略迟到结果。已知不可达、限流或尚在检查的新固定来源不能提交。样本未验证单独提示。保留本地模型的使用路径。

[准备计划](../../../src-tauri/src/engine/preparation.rs)离线盘点，确认绑定完整策略、目录和文件身份。仅在确认后有缺失文件时，[资源任务](../../../src-tauri/src/engine/resources.rs)才在[传输模块](../../../src-tauri/src/engine/resources/transfer.rs)按自动策略重新探测，结果仅限当前任务。固定策略不触发其他站点的探测。

[逐文件核验](../plans/domestic-model-weights.md)提供 29 条直取路径。魔搭、GitCode、魔乐只处理精确匹配的缺失权重，不处理归档、普通小文件或已验证缓存。SDK 固定别名，hf-hub 负责平台解析、样本竞争和共用断点。平台失败依次尝试剩余候选和主源。自动模式的主源返回 429 时最多另选一次，不循环。磁盘、检查点或最终摘要错误直接结束。进度显示当前传输平台，遥测中的端点分类只表示本次计划的主源，不上报临时地址。

### 原生验证和日志边界

[原生验收记录](../../desktop-studio/model-progress-validation.md)覆盖魔搭、GitCode 断点切换和回环限流。此前 hf-hub-multi 0.1.0 在重试耗尽时会把完整地址写入日志，签名参数可能随之落盘。0.1.1 的重试和断点日志已移除地址及错误原文，TaleChime 的领域错误只保留分类与受控细节。桌面按[下载事件定义](../../posthog-release.md)分开处理产品分析和自动错误报告，未选定主源的故障不归到官方。

## 固定文件与探测范围

[模型下载架构](../plans/model-download-architecture.md)已在[开发版](../../../openspec/changes/adapt-model-download-feedback/tasks.md)接入。保留官方、HF Mirror 和自定义地址。自定义服务可按 `{base}/{owner}/{repo}/resolve/{commit}/{filename}` 提供普通文件，保留 base 子目录。只对匿名、已确认的固定文件启用。缺 Hub 头或 HEAD 405/501 时从原站取文件，拒绝跨域普通文件跳转、身份冲突和错误摘要。没有额外服务器或 CDN。

## 2026-12-31 国内镜像复测与选用

替代首轮三个手选项的安排。[宿主表](../../../src-tauri/src/download_sources.rs)分别配置自动选择资格和普通文件能力。表中自动资格只对自动策略生效。非默认端口、不同协议、子目录及相似域名仍按自定义处理。限流时优先回官方，再选延迟最低的合格镜像，排除原来源。备用地址只用于本次任务，不改变用户设置。

| 地址 | 实际协议与证据 | 选择规则 |
| --- | --- | --- |
| huggingface.co | Bandit 走 Xet | 参与推荐，回退时优先选择，从官方开始的任务不自动离开 |
| hf-mirror.com | Bandit 走 Xet | 参与推荐和限流回退 |
| [hf-mirror.net](https://hf-mirror.net/) | 无完整 Hub 头，HTTP 206。固定许可、Bandit、MOSS 两份权重的范围均与官方一致，Bandit 完整校验通过 | 使用 mirror_net 标识。入口可达且固定许可样本通过才可自动选择，可作为回退起点和目标 |
| beta.hf-mirror.com | Alpha 和 Beta 的 HTTP 权重重定向均落在 us.aws.cdn.hf.co，宿主 Auto 均走 Xet | [选择器](../../../src/components/models/download-strategy-editor.tsx)只列 Beta 作为手选备用，选中才探测。原 Alpha 地址按自定义保留，不静默改成 Beta |

### 其他候选的实测结果

下表考察的是能否直接替换 Hub 基地址。后续[按平台原生接口核验权重](../plans/domestic-model-weights.md)发现，魔搭与魔乐可以提供一批相同的文件，GitCode 还覆盖默认 VoxCPM2 Q8。它们需要单独映射，未加入通用镜像列表。

本次用本机线路匿名请求同一路径的 IndexTTS 许可文件，固定提交 `acb7cf4233eb29d6288e1d6d76d5bc5ddf82284b`，要求 1,515 字节和正确 SHA-256。通过后对 Bandit 与 MOSS 取首 64 KiB 比对，并区分最终文件主机和入口。调研允许跟踪公开 HTTPS 跳转以识别线路，应用普通文件分支仍拒绝跨域。不以站点宣传、首页连通或 HTML 206 判定可用。

| 候选 | 本次未加入原因 |
| --- | --- |
| [Sufy](https://hf-cdn.sufy.com/) | 许可和 MOSS 配置 GET 503，权重可下载。HTTP 权重跳转与官方共用 CDN，见下方分流复测 |
| [模力方舟 HF 接口](https://moark.com/docs/products/models/download) hf-api.gitee.com | 入口与许可均为 502 |
| [Xget 的 hf 前缀](https://github.com/Altixu/Xget/blob/main/README.md) | 入口 HEAD 200，许可 GET 429 |
| [AI 快站](https://aifasthub.com/) 与 hugging-face.cn | 许可跳回 huggingface.co，两份权重范围最终均由官方 CDN 提供，不增加独立线路 |
| hf.neolink-ai.com、baize-ai.daocloud.io、awsdownload.wisemodel.cn | 分别为连接超时、证书不通过、TLS 握手失败。未关闭安全校验 |
| modelscope.cn/models、www.modelers.cn/models | 当前固定仓库与提交路径分别为 404、返回 HTML 的 206。后者长度也是 1,515 字节但摘要不同 |
| hugging-face.org.cn、gh-proxy.com、ghproxy.net 等 | 固定路径返回 404 或 403，不能作为通用文件地址 |

[宿主实测](../../desktop-studio/model-progress-validation.md)只代表当时线路和已测模型，不表示长期可用或涵盖国内全部运营商。未部署自有节点，未上传或转存权重。

### Sufy 仅下载权重的可行性（2026-12-31，macOS）

同一固定提交下，MOSS-TTS-Realtime 的 `config.json` 经 307 后 GET 503，`model.safetensors` 能读。Bandit v2、MOSS 和 Qwen3-ASR-0.6B-hf 的权重请求均经 302 跳至 `us.aws.cdn.hf.co`，偏移 8 MiB 的 64 KiB 范围均为 206，内容与官方相符。此前完整校验过 Bandit。现有证据只能区分这两类文件的响应，不能推断固定大小阈值，也不能把 Sufy 计为独立的 HTTP 权重线路。

TaleChime 的 `download_progress_probe` 使用隔离缓存和固定 MOSS 权重。Sufy Auto 走 Xet，6.26 秒时已持久化 54,673,408 字节。另一次从空缓存强制 HTTP，Sufy 单连接下载 20 秒后暂停于 4,605,779 字节，换进程指定 hf-mirror.com 后从相同覆盖量继续，达到 9,090,804 字节。两次均为限额抽样，未完成 MOSS 整文件校验，也未触发桌面端自动回退。

候选方案尚未启用。由 TaleChime 在已确认清单内按文件选择客户端，只让明确的权重尝试备用入口，配置、许可等沿用主源。沿用同一缓存与固定身份校验。若主源的元数据入口受限而官方 CDN 仍可达，备用入口可能有用。若官方 CDN 本身不可达，共用该 CDN 的 HTTP 入口无法解决问题。当前仍沿用[限流回退规格](../../../openspec/changes/harden-download-sources/specs/native-model-preparation/spec.md)。

## 触发条件

线上 `model_prepare_failed` 在 hf-mirror.com 出现 `ratelimited`。早期预检只能判断 TCP 能否连接，无法确认镜像能否解析文件。旧下载客户端还可能将宿主提供的凭据发给第三方镜像。

## 事实依据

- 固定清单引用的 26 个模型仓库经镜像 API 逐个核对，全部 `gated=false`、`private=false`；官方音色包 `yexiyue/castglean-voices` 是匿名可访问的 Dataset。没有任何下载需要 Token。
- 2026-12-30 从国内网络实测：hf-mirror.com 对 `/api/models` 与 `resolve` 正常（`yexiyue/talechime-resources/resolve/main/README.md` 返回 307，约 1 秒）；`hf-cdn.sufy.com` 首页 200 但这两类路径 5 秒超时；huggingface.co 不可达。并发 28 个请求时 hf-mirror.com 返回非 JSON，串行正常。
- aifasthub 和 ModelScope 未通过本应用固定路径的通用镜像验证。魔搭按平台仓库和提交单独核验。

## 决定

- **所有来源匿名。** 取代此前仅向官方源发送凭据的方案。固定资源无需鉴权，应用从输入界面、IPC、持久设置和下载确认指纹中移除凭据。旧 `engine.json` 中的凭据按未知字段忽略，不主动迁移。旧值可能留在磁盘上。下次正常保存时，应用只写入[四个现行字段](../../data-format.md#引擎设置-enginejson-v2)。
- **自动推荐和回退以宿主来源表为准。** [KNOWN_SOURCES](../../../src-tauri/src/download_sources.rs) 包含官方、hf-mirror.com 和 hf-mirror.net。新增一行必须先在国内网络实测其 `resolve` 路径可用。
- **按来源验证。** 对应用自己的仓库发 HEAD `resolve`，5 秒超时、不跟随跳转；2xx/3xx 可达，429 显示限流与延迟，不推荐、也不作为自动回退目标。其余响应和超时显示不可达。TCP 可连但不提供 Hub 接口的站点会判为不可达。hf-mirror.net 还需在同一五秒预算内完成匿名许可样本范围 GET，长度、范围、摘要均正确才参与推荐和回退。显示和排序使用 HEAD 延迟。所有策略共用 `probe_download_strategy`，自定义地址按需检测，向导与存储管理都在地址合法且停止输入 350 毫秒后调用，忽略过期结果。自定义源探测固定的 [IndexTTS 许可样本](../../../src-tauri/src/download_sources/sample.rs)。带 Hub 元数据只标入口可达，其余普通响应按范围读 1,515 字节，额外读至多一字节检查超长。HEAD 与 GET 共用五秒，禁用跳转，不写缓存。样本缺失或不符仍允许保存合法地址，逐文件验证决定实际可用性。
- **按需显示详情。** 首启默认只展示当前选择、检测结论和请求范围。展开可以更改，入口响应时间只说明可达性，不能预测下载速度。
- **统一保存。** 下载源和模型缓存目录共同决定模型下载行为。在「存储管理」一起修改、保存或放弃，切换分类保留草稿。
- **限流回退一次。** 自动策略选中的主源限流且本地检查点未失败时，按来源 ID 排除当前主源，从同次检测结果中选取备选，排除不可达和限流来源，优先官方，否则选最快的其他已知镜像。无备选时按限流失败处理。不碰自定义端点，不改用户设置，若三类目录变化、缺失文件超出原集合或总量增长，则停止并要求重新确认。备用源盘点失败按本次错误上报。切换时把任务登记的客户端换成备选，取消后的检查点检查才对应实际下载。
- **每次准备只有一个结果事件。** 回退时 `model_prepare_completed` / `model_prepare_failed` 的 `endpoint_type` 记录本次计划的主源类别，并新增 `fallback_from`（来源 id）。现有稳定性告警的分组键不含该字段。

本轮[验证记录](../../desktop-studio/model-progress-validation.md)区分测试宿主和历史原生验收。

## 历史验证边界（旧界面）

2026-12-31，macOS 开发版。Rust 单测验证所有来源与回退配置不带凭据、含多余字段的旧配置保留目录并在下次保存时只写当时的字段，回环服务核对下载器实际发出的解析请求没有授权头。[下载源回归](../../../e2e/settings/setup-models.spec.mjs)覆盖限流、离线、延迟结果、向导保存后进入存储管理。[分区回归](../../../e2e/settings/engine-storage-form.spec.mjs)覆盖下载源与目录同时编辑、保存、放弃、回执丢失和冲突恢复。WebKit 对禁用输入框的焦点处理与 Chromium 有差异，进入保存核对状态时，若焦点仍在刚编辑的输入框，需显式移到核对提示。

macOS 原生调试窗口已核对两个入口的下拉菜单和实时探测。「存储管理」中的下载源与「通用设置」中的界面语言均使用 176 像素宽的下拉框，左右边缘对齐。早期仅做界面验收，后续公网权重实测使用隔离缓存，见上文。

以下为此前验证记录。

回环 HTTP 服务覆盖 200/302/307/429 可达、404/500 与挂起连接不可达、探测是对 `resolve` 路径的 HEAD；回退资格覆盖已知镜像触发、官方与自定义不触发、检查点失败与非限流不触发、备选优先级。[浏览器回归](../../../e2e/settings/setup-models.spec.mjs)覆盖中英文、亮暗主题、全部不可用、限流、切换、自定义地址校验与去抖。macOS 隔离调试窗口验证了中英文、亮暗主题和 1024×680 布局。已知来源返回可达与延迟，回环服务实测自定义地址的 HEAD 请求不带凭据，200 与 429 分别显示正常与限流，保存后重启仍选中自定义地址。正式包实际限流续传、`fallback_from` 到达 PostHog 和 Windows、Linux 原生窗口尚未验收；Sufy 的后续复测结果见上文。
