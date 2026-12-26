# Design

## Context

当前 `ImportedWorkspace` 在左侧渲染虚拟化章节树 `ChapterDirectory`，在底部通过 `ChapterAudioTrack` -> `ChapterAudioControls` 渲染常驻播放栏；`usePlaybackQueue` 原本在 `ChapterAudioControls` 内部实例化，`PlaybackQueue` 浮层使用非虚拟 `<ol>` 渲染整本书 `chapters`，并在底部挂载 `QueueProduction`。离开章节工作台后，`DesktopShell` 渲染全局 `ChapterPlaybackBar`，复用同一个 `PlaybackQueue`。

## Goals / Non-Goals

**Goals**

- 消除工作台内「左侧目录」与「底部全书播放列表」的重复，让左侧目录成为唯一的全书章节列表。
- 保持阅读焦点与播放焦点独立：左侧目录点行切正文，点行尾播放图标只切播。
- 保持 `ChapterDirectory` 定高虚拟树（`ROW_HEIGHT = 36`）与 WAI-ARIA `tree` 键盘导航、roving `tabIndex` 不退化。
- 底部「连播队列」浮层只承接批次章节、内联 `ChapterAnalysisTask` 进度、批次控制与「生成并连播」，跨页无批次时隐藏图标。

**Non-Goals**

- 不引入自定义乱序歌单或跨书播放列表。
- 不改变底部播放栏左区只读状态、中间走带上一章/下一章的目录顺序切章语义。
- 不改动 Rust 宿主 `listening_batches` 数据格式与 IPC 命令。

## Decisions

1. **在 `ImportedWorkspace` 提升 `usePlaybackQueue` 状态**：
   - `ImportedWorkspace` 计算 `queueWorkspace` 并调用 `usePlaybackQueue(player, queueWorkspace)`，将同一 `PlaybackQueueState` 传给 `ChapterDirectory` 和 `ChapterAudioTrack` / `ChapterAudioControls`（`ChapterAudioControls` 仍保留可选 `queue` prop 并在未传入时内部创建，兼容单测与独立夹具）。
   - `usePlaybackQueue.choose(id, override?)` 支持在浏览另一本书时显式指定 `projectId` 与 `mode`，使在 B 书目录点击播放按钮能直接切播 B 书章节而不误用 A 书 ID。
   - 切播无音频或读取失败写入共享 `queue.rowError`，由底部播放栏左区既有 `playbackNotice` 统一提示，避免在定高目录树中撑开行高。
2. **左侧目录行尾双态槽位**：
   - 章节行 `<button role="treeitem">` 根据行尾可能出现的操作按钮预留右侧内边距；常态右侧展示：正在播放章的 `VolumeIcon`（`text-playback`），或当前工程未完/活跃批次中未就绪章节的轻量状态点（进行中/分析中/生成中、待继续、失败，带 tooltip/无障碍说明）。
   - 悬停或焦点进入该行时，右侧操作区显示「播放按钮 + `...` 编辑菜单」并隐藏常态状态点，避免挤压标题。正在播放且无播放失败时，播放位仍保留 `VolumeIcon` 指示，播放失败时可点击重试。
   - 播放按钮采用与 `...` 菜单一致的 roving `tabIndex`（仅活动行 `tabIndex={0}`）。
3. **「连播队列」浮层收敛为批次视图**：
   - 定义 `hasVisibleBatch(batch)`：批次存在且至少包含 1 个章节；单章已完成且无其他未完状态时视为无活跃连播批次。
   - 工作台内（`workspace` 存在）：右区始终显示「连播队列」图标（`data-action="playback-queue"`），因为用户随时可以从当前阅读章发起「生成并连播」；打开后：
     - 有批次时：仅渲染 `batch.chapters`（含逐章阶段、播放标记/hover 切播、正在分析章内联 `ChapterAnalysisTask`）、可选 `progress` 与 `QueueProduction`（摘要、停止/继续与连播表单）。
     - 无批次时：不渲染全书列表，仅显示紧凑引导文案 + `QueueProduction`（发起连播表单，或末章提示）。
   - 跨页/跨书全局播放栏（`workspace` 不存在）：
     - 无可见批次时直接不渲染「连播队列」图标。
     - 有可见批次时渲染「连播队列」图标，浮层内展示该书批次章节与进度、批次停止控制（当可停止时）以及「返回播放位置」按钮（由 `ChapterPlaybackBar` 传入 `onReturn`）。

## Risks / Trade-offs

- **目录收起时切播全书其他章**：收起目录后，用户仍可通过底栏走带的上一章/下一章切章，或在需要挑章时展开目录（`⌘/Ctrl+B`）；这是消除两份全书列表重复的合理取舍。
- **单章独立生成进度展示**：现有 `ChapterAudioControls` 会把 `backgroundProgress` 传入 `PlaybackQueue` 的 `progress` 插槽，在无批次但后台正在生成单章时，工作台内打开「连播队列」仍可看到该 `progress` 条，不丢失进度反馈。
