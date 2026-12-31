# 下载源、凭据与限流回退

2026-12-31，适用于 0.3.9 之后的开发版，三平台。规格见 [harden-download-sources](../../../openspec/changes/harden-download-sources/specs/native-model-preparation/spec.md)，向导要求见 [first-run-onboarding 增量](../../../openspec/changes/harden-download-sources/specs/first-run-onboarding/spec.md)。

## 触发条件

线上 `model_prepare_failed` 以 `ratelimited` 出现在 hf-mirror.com。核对下载链路时发现两处与界面承诺不符：预检只做 TCP 握手，选中「自定义」后没有检测；设置页写 Token「不会发往第三方镜像」，但 hf-hub 客户端在 `transfer/http.rs` 对所有端点的 `resolve` 请求都附带 `Authorization`，宿主 [download_config](../../../src-tauri/src/engine/config.rs) 又无条件把保存的 Token 交给客户端。

## 事实依据

- 固定清单引用的 26 个模型仓库经镜像 API 逐个核对，全部 `gated=false`、`private=false`；官方音色包 `yexiyue/castglean-voices` 是匿名可访问的 Dataset。没有任何下载需要 Token。
- 2026-12-30 从国内网络实测：hf-mirror.com 对 `/api/models` 与 `resolve` 正常（`yexiyue/talechime-resources/resolve/main/README.md` 返回 307，约 1 秒）；`hf-cdn.sufy.com` 首页 200 但这两类路径 5 秒超时；huggingface.co 不可达。并发 28 个请求时 hf-mirror.com 返回非 JSON，串行正常。
- aifasthub、ModelScope 是独立站点，不兼容 Hub 接口，不能作为 `HF_ENDPOINT`。

## 决定

- **凭据只发官方主机。** `download_config` 按规范化后的 HTTPS 根地址精确匹配，明文 HTTP、非默认端口和自定义路径都不附带 Token。`huggingface.co.example.net` 这类形似主机按自定义处理。`EngineSettings` 带 `deny_unknown_fields`，字段保留以读旧文件；已保存的 Token 不删除。向导移除 Token 输入，设置页保留并写明规则。
- **来源表是唯一事实。** [KNOWN_SOURCES](../../../src-tauri/src/setup.rs) 目前只有官方源与社区镜像。新增一行必须先在国内网络实测其 `resolve` 路径可用。
- **探测用下载器的第一个请求。** 对应用自己的仓库发 HEAD `resolve`，5 秒超时、不跟随跳转；2xx/3xx 可达，429 显示限流与延迟，不推荐、也不作为自动回退目标。其余响应和超时显示不可达。TCP 可连但不提供 Hub 接口的站点会判为不可达。自定义地址走独立命令 `setup_probe_endpoint`，向导在停止输入 500 毫秒后调用。
- **来源状态只出现在选择列表。** 向导的下载源改为单选列表，每行显示状态、延迟与推荐标记；系统预检只保留运行环境、CUDA 与缓存目录。
- **限流回退一次。** 已知镜像限流且本地检查点未失败时，按来源 ID 排除当前镜像（含尾斜杠等写法），并发探测其余已知来源，官方可达选官方，否则最快的其他已知镜像；都不可达直接按限流失败。不碰自定义端点，不改用户设置，若重新盘点的缺失字节超过已确认的缺失总量则停止。备用源盘点失败按本次错误上报。切换时把任务登记的客户端换成备选，取消后的检查点检查才对应实际下载。
- **每次准备只有一个结果事件。** 回退时 `model_prepare_completed` / `model_prepare_failed` 的 `endpoint_type` 记录实际使用的来源，并新增 `fallback_from`（来源 id）。现有稳定性告警的分组键不含该字段。

## 验证边界

Rust 单测覆盖：官方附带、镜像与自定义不附带凭据、形似主机不附带、旧设置文件含 Token 仍可读取；回环 HTTP 服务覆盖 200/302/307/429 可达、404/500 与挂起连接不可达、探测是对 `resolve` 路径的 HEAD；回退资格覆盖已知镜像触发、官方与自定义不触发、检查点失败与非限流不触发、备选优先级。[浏览器回归](../../../e2e/settings/setup-models.spec.mjs)覆盖中英文、亮暗主题、全部不可用、限流、切换与自定义地址校验、去抖和保留凭据。macOS 隔离调试窗口验证了中英文、亮暗主题和 1024×680 布局。已知来源返回可达与延迟，回环服务实测自定义地址的 HEAD 请求不带凭据，200 与 429 分别显示正常与限流，保存后重启仍选中自定义地址。正式包实际限流续传、`fallback_from` 到达 PostHog 和 Windows、Linux 原生窗口尚未验收；Sufy 镜像只在一次国内网络实测中超时，未在其网络复测。
