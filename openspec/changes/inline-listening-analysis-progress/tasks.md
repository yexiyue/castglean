# Tasks

- [x] 1. 在 `src/components/listening/batch-progress.tsx` 抽出批次当前章与分析任务选择逻辑，并新增非阻塞顶部任务条 `ListeningBatchBanner`。
- [x] 2. 升级 `src/components/projects/playback-queue.tsx`：`PlaybackQueueStatus` 在分析阶段就地显示子阶段与窗口数；`QueueChapters` 内联展示 `ChapterAnalysisTask`；彻底移除 `viewAnalysis` 与路由 `HistoryState.listeningAnalysis`。
- [x] 3. 清理 `src/components/projects/playback-queue-production.tsx` 中的 `查看分析` 按钮与 `viewAnalysis` 属性。
- [x] 4. 重构 `src/components/projects/imported-workspace.tsx`：移除 `listeningDetails` / `listeningTarget` 独占覆盖层与 `返回会话` 分支，在助手页签顶部挂载 `ListeningBatchBanner`。
- [x] 5. 更新中英文文案目录（`pnpm i18n:extract` 及补全英文翻译）。
- [x] 6. 重写 `e2e/chapters/listening-analysis.spec.mjs` 并运行前端类型检查、lint、单测与相关 Playwright 浏览器回归。
