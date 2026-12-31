# 下载进度误报「等待数据」

2026-12-31，TaleTwill 0.3.9 后开发版，macOS。**界面误报已修复**。固定权重首个 Xet 重建片段晚于 5 秒的条件已实测。早期样本缺少独立接收计数。87048ee 改用 xet-data 会话后已实测接收先于重建，无法反推旧样本当时的网络状态。下文的故障链对应改造前的 `91915bf`，当前实现见[架构](../plans/model-download-architecture.md)和[验证](../../desktop-studio/model-progress-validation.md)。

## 现象

模型下载进行中，界面显示「等待数据」，进度条转为灰色，并提示「暂时没有新数据。可以等待，或暂停后继续下载」，而网络实际仍在接收。用户反馈是「有时候」，与下载源和所处阶段有关。

## 原因与同日勘误（旧实现）

初查把目录下载和批量下载的轮询器套到了共享缓存下载上，曾建议只接通 AggregateProgress，并认为超时已按真实网络活动计时。以下复核取代这两项判断。依据是应用锁定的 [fork 源码](https://github.com/yexiyue/hf-hub/tree/91915bf8fc5b394352411ef6d839759d369e3f41/hf-hub/src)。

```mermaid
flowchart TD
    A[hf-hub] --> B[目录或批量 Xet 文件组]
    B --> C[轮询组级 AggregateProgress]
    A --> D[实际单文件共享缓存]
    D --> E[Xet 乱序流或 HTTP]
    E --> F[Journal 按有效写入区间发 Progress]
    F --> G[TaleChime FileProgressBridge]
    G --> H[宿主按逻辑增量估速]
    H --> I[5 秒无增量可能显示等待数据]
```

1. TaleChime 的 `downloads.rs` 使用 `download_file()`，没有指定 local_dir。fork 的 `repository/download.rs` 走共享缓存分支。Xet 使用 `resumable_xet_source` 和 `XetDownloadStreamGroup`，调用 `download_unordered_stream`。hf-xet 1.8.0 的乱序流 progress 只公开 ItemProgressReport，缺少网络计数。另一条 `xet.rs` 轮询器需要 XetFileDownloadGroup。
2. `transfer.rs` 在接收数据前通过 Journal 发布断点基线，之后 `transfer/checkpoint.rs` 按写入覆盖增量上报。文件已写入与已同步到断点有时间差。缓存分片路径没有发网络 AggregateProgress。FileProgressBridge 确实只接受 Progress，单改它拿不到该信号。
3. [宿主](../../../src-tauri/src/engine/resources.rs)先发下载基线。[进度聚合](../../../src-tauri/src/engine/progress.rs)收到首个文件事件后才启动样本，按各文件高水位减初值求和。首个事件可以是零或恢复值。满 5 秒无新增逻辑量会置 stalled。此前已有任务基线，首字节前也可能已在计时。
4. [前端](../../../src/lib/models.ts)在总量已知且全部字节到齐时优先显示「正在完成下载…」。其余下载中状态才可能显示「等待数据」。[进度组件](../../../src/components/models/model-resource-feedback.tsx)把 stalled 当作暂停处理，灰色和建议暂停会放大误判。

## 哪些阶段可能触发

| 阶段 | 观测边界 |
| --- | --- |
| Xet 取块、解压与重建 | 网络可能在动。2026-11-05 的 120 秒、约 168 MB 来自当时的进程计数，不代表当前路径复现 |
| 前置请求、等锁、等待执行槽 | 未收到文件基线时聚合器尚不判停顿。已有样本且所有文件都无新增量时才可能触发 |
| 逐文件校验与发布 | fork 对符合条件的 ETag 校验，TaleChime 另按清单核验。任务未满且其他文件无增长时可能触发，整体已满时前端有完成态保护 |
| 真正的网络停顿 | 仅凭文件进度无法与以上情况区分 |

HTTP 的请求读超时和 Xet 的片段期限不同。`transfer/xet.rs` 的首片段 30 秒含开流，随后每次等下一片段 90 秒，另有初始化 15 秒。持续接收但未产出片段时仍可能超时，Auto 可能回退 HTTP。此为代码风险，未证明本次实际发生。历史[对照](../../desktop-studio/download-task-design.md)显示官方与镜像都曾走 Xet，不能按域名推断协议。

## 参考：SwarmDrop 的进度契约

用户旧项目 SwarmDrop（本机 `/Volumes/yexiyue/SwarmDrop`）的 `DESIGN.md`「Transfer Progress Contract」一节与实现（`crates/transfer/src/progress.rs`、`packages/shared-view/src/transfer/progress.ts`、`packages/file-browser/src/progress.tsx`）给出对照：

- 进度条只回答「传了多少」，其他状态不得借用它的形状。本机准备与在线传输用固定色调区分：灰色表示本机在忙、线上没有字节，品牌色表示字节在动。
- 任何本机阶段超过约 3 秒都要给出百分比或 ETA；只有 spinner 的一分钟与卡死无法区分。
- 停顿只撤回速率与 ETA 的声明，用占位替代，不把进度条变灰，也不建议暂停；灰色留给用户主动暂停。
- 「收到字节」不等于「文件已保存」，发布是文件级事件，在活动布局内切换色调，300 毫秒内不揭示以免频闪。
- 停滞两端都处理：后端样本超出 3 秒滑窗即速率归零；前端按 `PROGRESS_STALE_MS`（6 秒，2 倍滑窗）自行判帧陈旧，因为进度只从收块路径发出，没有自走的 tick。

TaleTwill 的差距在于把线上与本机混成一个字节计数器，再把「计数器不涨」升格为用户可见状态。

## 已实施的处理

见[模型下载架构](../plans/model-download-architecture.md)。用缓存路径探针记录实际协议、片段间隔、活动信号是否可得、切换与校验。区分限时停止、宿主 Channel 有正速率和整文件校验完成。灰色留给主动暂停，估计过期只隐藏速度和 ETA。87048ee 通过每次尝试的独立 FileDownloadSession 取得载荷，首次正量 2.94 秒，首次正覆盖量 4.77 秒。接收量仅作当前文件提示，不能据此重算完成百分比。

## 未验证边界

旧版 c11c21b 的 SDK Auto 首次正逻辑量为官方 7.69 秒、镜像 7.31 秒，无法拆出首个网络包与重建之间的精确间隔。SHA-256 校验耗时是估算。官方源纯 HTTP 的限流表现、Windows 与 Linux 原生窗口中的进度表现仍未验证。macOS 新版已验重启续传，见[验收记录](../../desktop-studio/model-progress-validation.md)。
