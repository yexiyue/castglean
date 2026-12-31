# 模型下载的文件身份、传输与进度

2026-12-31，TaleTwill 0.3.9 后开发版已接入。[桌面构建配置](../../../.github/desktop-build.json)固定 [TaleChime b8b67a7](https://github.com/yexiyue/talechime/commit/b8b67a71a566e4f668187aae4d2ce2ffd9ce3284)，[宿主锁文件](../../../src-tauri/Cargo.lock)和 SDK 固定 [hf-hub-multi 0.1.0](https://crates.io/crates/hf-hub-multi/0.1.0)，两端 hf-xet 均为 1.8.2。原 Git 依赖 578450c 的验收作为历史基线。[验收记录](../../desktop-studio/model-progress-validation.md)区分回环、真实限额下载、缓存复用和原生窗口。[来源决策](../decisions/download-sources.md)和[进度复核](../lessons/download-progress-stall.md)同步更新。未部署额外服务，三家平台只作为权重候选。

### 已落地的 Xet 观察边界

hf-xet 的单流只公开文件输出。hf-hub-multi 复用下层 xet-data 每文件尝试独占的 FileDownloadSession，所有范围共享同一份载荷进度。SDK 把会话读数与去重文件覆盖、可恢复前缀、校验量分开。桌面仅在当前文件缺少速率估计时显示本次接收量。协议切换时从新尝试开始，校验与暂停不保留该提示。CAS 读取空闲上限为 20 秒，重建首片段上限为 30 秒，后续片段为 90 秒。采样不延长输出期限。

## 改造前的限制（91915bf）

固定清单已经给出仓库、不可变提交、相对文件名、大小、SHA-256 和引擎逻辑路径。改造前 TaleChime 在 `crates/talechime-backends/src/downloads.rs` 用单文件共享缓存路径。即使指定 Http，fork 仍先对 resolve 做 HEAD，正常冷缓存分支要求 ETag、X-Repo-Commit，并使用远端大小。X-Xet-Hash 只决定是否有 Xet 候选。无 Xet 的 Hub 镜像本来就能工作，缺 Hub 响应头的普通文件源才是缺口。一次 HEAD 或入口域名不能证明大文件在当地分发。历史镜像与官方曾共用官方 CAS，[当时的对照](../../desktop-studio/model-progress-validation.md#xet-网络接收与镜像复核2026-11-05)不能代表当前线路。

[固定 fork 的入口](https://github.com/yexiyue/hf-hub/blob/91915bf8fc5b394352411ef6d839759d369e3f41/hf-hub/src/repository/download.rs#L435-L651)已经让两种传输共用 RangeSource、覆盖区间、4 MiB 断点和锁。远端 ETag 同时参与临时文件、锁和 blob 命名，换来源时可能丢失可复用进度。fork 对符合条件的 ETag 做散列并发布后，SDK 再核对固定清单，最后还有重新盘点。接入普通 HTTP 前要把可信清单校验前移至共享发布前。不能把任意服务器的 ETag 当作清单摘要或路径片段。

## 本轮范围

用户要求保持来源简单，不部署自有服务器或付费 CDN。官方、hf-mirror.com 和 hf-mirror.net 参与自动选择。hf-mirror.net 允许无 Hub 头的普通文件，额外校验许可样本。Alpha 和 Beta 共用官方大文件线路，仅保留 Beta 手选入口。已保存的 Alpha 地址由自定义入口原样承接。首期让自定义入口兼容同一路径下的普通 HTTP(S) 文件，保持 v1 设置和操作方式。路径约定为 `{base}/{owner}/{repo}/resolve/{commit}/{filename}`，逐段编码并保留 base 子路径。支持 HEAD 不可用和缺少 Hub 专有头的文件源。自定义源仍需按约定放置文件，不能任填下载页或平台首页。已知源继续使用 Hub 解析。用户主动指定的普通文件地址无须连接官方补元数据。

暂缓任意模板、远程来源目录、独立下载仓库与自建分发。IndexTTS 的 `indextts/resources.json` 此版本含 33 文件、4 仓、8,202,543,633 字节，其中自有仓库 22 文件占约 57%。覆盖一个仓库无法覆盖整个模型。以后若有免费候选，先核实大文件上限、长期免费流量、匿名直链、国内真实权重与续传、文件一致性和再分发条件。未确认前不内置、不上传、不作为交付依赖。官方音色包有独立来源约束和安装流程，保持原样。

[国内平台权重核验](domestic-model-weights.md)已按各平台提交检查真实文件，验证了魔搭与 GitCode 的跨源分段拼接。开发版按[规格](../../../openspec/changes/route-pinned-platform-weights/design.md)在主源之外加入三家权重候选。按原仓库、提交、文件名、长度和摘要完整匹配，魔搭和魔乐使用平台固定提交，GitCode 以 LFS 对象和长度解析。偏移 8 MiB 的 64 KiB 范围和摘要正确才可接手。原 SHA-256 锁、v2 断点和最终快照保持一致。

## 实施边界与顺序

```mermaid
flowchart TB
    A[TaleTwill 确认文件集合、来源和目录] --> B[TaleChime 冻结的 ResourcePlan]
    B --> C[固定文件身份与缓存盘点]
    C -->|缺失| M{策略允许且身份匹配}
    M -->|否| D{解析主源}
    M -->|是| N[魔搭、GitCode、魔乐按样本竞速]
    N -->|范围和摘要通过| P[按缺失区间下载]
    P -->|网络或范围异常| Q{还有候选}
    Q -->|是| N
    Q -->|否| D
    N -->|无合格样本| D
    P --> G
    D -->|Hub 元数据| E[Xet 或 HTTP]
    D -->|自定义普通文件| F[HTTP Range 或顺序读取]
    E --> G[fork 共用区间写入和断点]
    F --> G
    G --> H[按本地大小和 SHA-256 校验]
    H --> I[发布共享 blob 与快照]
    I --> J[重新盘点]
    C -->|已校验| J
    G -.-> K[SDK 按文件和尝试上报活动]
    H -.-> K
    K --> L[宿主聚合与界面]
```

1. **fork 与 hf-xet**。先给当前缓存乱序流做有界基线，单独观测网络、首片段、后续间隔和协议回退。核实锁定版本可用接口，必要时向流式接口补观测。网络未知时如实标缺失，重建期限与网络空闲分开。复用 fork 的写入器，不在宿主另写一套。将固定身份文件下载做成受限入口，普通 Hub 客户端行为不变。
2. **TaleChime**。将可信大小、摘要、快照位置传到底层，用独立的确认子集和来源策略约束下载。固定身份决定可复用区间，远端 ETag 只作该来源的验证线索。保留共享缓存惯例，Git blob 身份与 LFS SHA-256 有别。混用旧断点前必须证明身份与有效范围。跨源不能证明时保留原残片，重新获取。分块摘要留待有实际需要再扩展。
3. **TaleTwill**。保留来源表、匿名访问、原有目录设置和任务所有权。仅已知镜像 429 且检查点正常时允许一次既有回退。新计划须是原确认文件集合的子集，等大替换也应停止。自定义源禁止隐式换源。下载进度、任务恢复和就绪分别依据有效覆盖、已持久化前缀和完整校验后的盘点。

## 验收时看什么

- 网络实际收到的载荷可以含重试，可能压缩，未知不能记零。逻辑写入按不重复区间计数，保存后才可恢复。校验字节独立计数。速率和剩余量用相同口径，首个恢复基线不计速。无可靠样本时隐藏估计，暂停由用户操作决定。
- 本地回环覆盖无 Hub 头、HEAD 405、206、忽略 Range、短读、错范围、错误摘要、取消、崩溃恢复、锁竞争、旧缓存、两个并发文件。失败不得污染快照。重试或重新下载时不沿用无效高水位。
- 单独使用隔离 Hub 和 Xet 缓存，对固定权重比较官方与镜像 Auto、HTTP、实际 Xet，记录首片段、最长空窗、真实网络观测来源、重试原因、校验耗时和续传重复量。记录预算、中止与完整校验的区别。桌面另验原生窗口、三平台缓存和重启。普通测试不依赖公网。
- 规格先后为 TaleChime 的 `support-pinned-http-transfers`（fork 交付契约和 SDK）与桌面端 [adapt-model-download-feedback](../../../openspec/changes/adapt-model-download-feedback/proposal.md)。状态以各自任务清单为准。
