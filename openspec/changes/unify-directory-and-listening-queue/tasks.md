# Tasks

- [x] 1.1 扩展 `usePlaybackQueue`，支持跨书目录切播目标与共享队列状态实例，导出可见批次判定逻辑
- [x] 1.2 在 `ImportedWorkspace` 提升 `usePlaybackQueue` 并接入 `ChapterDirectory` 与 `ChapterAudioTrack`/`ChapterAudioControls`
- [x] 1.3 更新 `ChapterDirectory` 章节行：支持正在播放音量标记、批次轻量状态点、行尾 hover/焦点独立播放按钮与 roving `tabIndex`
- [x] 1.4 重构 `PlaybackQueue` 与 `QueueProduction`：更名为「连播队列」，移除全书目录渲染，仅展示当前批次章节与内联分析进度，支持工作台无批次紧凑态及跨页无批次隐藏与返回原书
- [x] 1.5 更新中英文翻译（`src/locales/zh/messages.po`、`src/locales/en/messages.po`）与受影响的 Playwright E2E 测试
- [x] 1.6 运行构建、lint、单测与相关 Playwright 回归测试，并同步知识库与文档
