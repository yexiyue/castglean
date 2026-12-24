# Design

## Context

前端已具备 `useListeningBatch`（按工程去重订阅）和 `useAnalysisProgress`（按任务 ID 查询标注/预审阶段与窗口进度）。此前为了查看后台收听批次的分析进度，前端在播放列表中加入了「查看分析」按钮，通过路由 `HistoryState.listeningAnalysis` 强制打开右侧栏并用 `<Activity mode="hidden">` 藏起整个 `AgentWorkspace`。这导致三个问题：底栏无细粒度反馈、入口路径过深、右侧独占页在分析结束后沦为空壳。

## Goals / Non-Goals

**目标**：
- 让收听批次的分析进度在用户视线所在处直接可见（底栏 + 播放列表内联 + 右侧助手顶部轻量任务条）。
- 彻底移除独占覆盖页、路由跳转状态和「查看分析」按钮，简化状态流。
- 保证右侧工程助手对话流、草稿和输入框始终可用。

**非目标**：
- 不改动 Rust 宿主批次调度逻辑，不将按钮触发的收听分析强行塞进 AI 对话气泡。
- 不改变播放栏左区只读、右区操作的分区约定（`docs/knowledge/decisions/playback-bar-zones.md`）。

## Decisions

1. **底栏左区就地呈现子阶段与窗口进度**：`PlaybackQueueStatus` 在 `waiting?.stage === "analyzing"` 且 `batch.status === "running"` 且存在 `analysisJob` 时，通过 `useAnalysisProgress` 读取真实阶段和窗口数，单行输出如 `正在标注 1/8`、`正在预审 3/8`、`正在保存分析结果…`，读失败时提示 `暂时无法读取分析进度`。
2. **播放列表逐章内联 `ChapterAnalysisTask`**：`QueueChapters` 中正在分析的章节行不再重复在右侧显示「正在分析角色」，而是在该行下方直接内联 `ChapterAnalysisTask` 呈现实时阶段与窗口计数。移除 `QueueProduction` 中的「查看分析」按钮与 `viewAnalysis` 回调。
3. **右侧助手顶部非阻塞任务条（`ListeningBatchBanner`）**：放在工作台助手页签的 `<AgentWorkspace />` 正上方，以 `border-b` 分隔，绝不隐藏对话和输入框。
   - 运行中显示当前处理章、多章就绪数（仅 `total > 1`）、实时分析进度或制作阶段，以及「停止生成」按钮。
   - 失败、中断或未完成停止时显示具体原因与「继续制作」及「关闭提示」按钮；关闭状态按 `batch.id:status:ready:failed` 隔离，状态变化或新批次启动时自动重新出现。
   - 全部就绪完成（`status === "finished" && failed === 0`）时返回 `null` 自动收起。
4. **复用共享批次选择函数**：在 `src/components/listening/batch-progress.tsx` 抽出 `activeBatchChapter` 与 `activeAnalysisJob`，供 `BatchResult`、`ListeningBatchBanner` 等共用，避免重复实现当前章筛选逻辑。

## Risks / Trade-offs

- **多处同时挂载 `useAnalysisProgress`**：底栏、打开的播放列表、助手顶部条最多同时存在 2–3 个轻量本地 SQLite 进度轮询（仅在 `analyzing` 活跃期间），开销极低且彼此独立清理，无需引入全局轮询管理器。
- **跨工程查看分析**：移除跳转入口后，用户在其他工程时仍可通过全局播放栏左区和播放列表浮层直接看到收听中批次的实时分析阶段与窗口进度，无需跨页跳转打断当前阅读。
