# Proposal

## Why

首次准备模型和后续换源需要一致的操作与可靠的探测结果。

- 线上 `model_prepare_failed` 以 `ratelimited` 出现在社区镜像端点，镜像限流后用户只能手动重试或换源。
- 原先的 TCP 握手无法判断镜像能否解析仓库文件，设置中也难以比较各个来源。
- 固定清单中的 26 个模型仓库与官方音色包均可匿名访问。保留 Hugging Face Token 会增加本地存储和请求泄露风险。

## What Changes

- **所有来源匿名下载**。移除模型下载鉴权，并从界面、配置、IPC 和确认指纹中删除下载凭据。读取旧设置时忽略多余字段，下次正常保存不写回，不保留兼容逻辑或主动迁移。
- **已知来源改为数据表**：官方源与社区镜像 hf-mirror.com 由一张常量表维护，预检与回退都从该表取值，新增来源只需加一行。
- **探测改为真实请求**：对每个来源发送下载器实际会发的 `HEAD {端点}/{应用自己的仓库}/resolve/main/README.md`，以 HTTP 响应与耗时判定可达，替代 TCP 握手。
- **自定义来源就地探测**：新增宿主命令按需探测任意端点，两处均在合法地址停止输入 500 毫秒后检测并显示可达性与延迟。
- **下拉选择下载源**。启动向导与「设置 → 存储管理」共用下拉框，收起时显示当前来源，展开后可比较各来源的实时状态、延迟与推荐标记。只有向导在未配置时自动选择最快的可用来源，存储管理显示当前值，空值显示官方源。
- **统一保存和放弃**。存储管理集中配置下载源、目录和缓存。
- **限流回退**：配置镜像且以限流失败、本地检查点未失败时，在可达且未限流的已知备选中优先选官方源，其次选最快的其他镜像，续传一次，不碰自定义端点；结果事件新增 `fallback_from`。
- 不内置其他国内镜像：`hf-cdn.sufy.com` 文档宣称支持 `HF_ENDPOINT`，但实测其 `/api/` 与 `resolve` 路径从国内网络全部超时；aifasthub、ModelScope 是独立站点，不兼容 Hub 接口。

## Capabilities

### Modified Capabilities
- `native-model-preparation`：匿名下载、旧设置读取、下载确认与限流回退
- `first-run-onboarding`：向导默认选择与共享下拉框的探测规则
- `desktop-interface-consistency`：设置分类和存储管理中的统一保存、放弃

## Impact

- 宿主：`src-tauri/src/engine/config.rs`（匿名下载与引擎设置）、下载确认指纹、`src-tauri/src/setup.rs`（来源表、HTTP 探测、探测命令）、`src-tauri/src/engine/resources.rs` 与 `engine.rs`（回退）、`src-tauri/src/telemetry/diagnostics/business.rs`（`fallback_from`）、`src-tauri/src/lib.rs`（命令注册）。
- WebView：启动向导、存储管理、共享下载源选择器、设置草稿、中英文文案与 `src/lib/bindings.ts`。
- 不修改 TaleChime。线上看板无需改动；现有稳定性告警的分组键不含 `fallback_from`。
