# Proposal

## Why

首启准备模型是激活的第一步，而下载源这一环有三处与事实不符或不够可靠：

- 线上 `model_prepare_failed` 以 `ratelimited` 出现在社区镜像端点，镜像限流后用户只能手动重试或换源。
- 预检只对官方源和 hf-mirror.com 做 TCP 握手，不验证镜像是否真的提供 Hub 接口；选中「自定义」后没有任何连通性检测，上下两段信息对不上。
- 设置页承诺 Token「不会发往第三方镜像」，但下载客户端对所有端点都附带 `Authorization` 头，宿主也无条件把保存的 Token 交给客户端。经核对，固定清单里 26 个模型仓库全部 `gated=false`、`private=false`，官方音色包是匿名可访问的 Dataset，没有任何下载需要 Token。

## What Changes

- **Token 规则**：宿主只在下载源为 huggingface.co 时附带 Token；镜像与自定义端点永不附带。首次引导移除 Token 输入；设置页保留为高级项并写明规则。设置文件字段保留，旧文件照常读取。
- **已知来源改为数据表**：官方源与社区镜像 hf-mirror.com 由一张常量表维护，预检与回退都从该表取值，新增来源只需加一行。
- **探测改为真实请求**：对每个来源发送下载器实际会发的 `HEAD {端点}/{应用自己的仓库}/resolve/main/README.md`，以 HTTP 响应与耗时判定可达，替代 TCP 握手。
- **自定义来源就地探测**：新增宿主命令按需探测任意端点，向导在输入合法地址后自动检测并显示可达与延迟。
- **选择列表带状态**：下载源改为单选列表，每个来源一行并显示实时状态、延迟与推荐标记；系统预检不再重复列出两个固定端点。
- **限流回退**：配置镜像且以限流失败、本地检查点未失败时，按探测结果选一个最优的已知备选来源（官方可达则官方，否则最快的其他已知镜像）续传一次，不碰自定义端点；结果事件新增 `fallback_from`。
- 不内置其他国内镜像：`hf-cdn.sufy.com` 文档宣称支持 `HF_ENDPOINT`，但实测其 `/api/` 与 `resolve` 路径从国内网络全部超时；aifasthub、ModelScope 是独立站点，不兼容 Hub 接口。

## Capabilities

### Modified Capabilities
- `native-model-preparation`：新增下载源凭据边界与限流回退要求
- `first-run-onboarding`：下载源选择与连通性检测要求变更

## Impact

- 宿主：`src-tauri/src/engine/config.rs`（Token 规则）、`src-tauri/src/setup.rs`（来源表、HTTP 探测、探测命令）、`src-tauri/src/engine/resources.rs` 与 `engine.rs`（回退）、`src-tauri/src/telemetry/diagnostics/business.rs`（`fallback_from`）、`src-tauri/src/lib.rs`（命令注册）。
- WebView：`src/components/onboarding/setup-wizard.tsx`、`src/components/settings/engine-storage-settings.tsx`、重新生成的 `src/lib/bindings.ts`。
- 不修改 TaleChime。线上看板无需改动；现有稳定性告警的分组键不含 `fallback_from`。
