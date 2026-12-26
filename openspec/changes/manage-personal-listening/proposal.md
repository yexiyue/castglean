## Why

个人听书用户需要在浏览其他章节时随时改变收听和制作计划。固定范围、只能停止的任务和无法区分可听章节的目录，让跳听、提前准备、断点返回和磁盘管理都需要额外操作。

## What Changes

- 目录展示可听性、过程与听过的位置，提供任意章的播放、制作、定位和筛选。
- 已选范围可以追加、插队、中断后恢复、移除和按失败章重试，后台准备与播放授权独立。
- 增加按书预生成、最近收听、返回跳章前位置、睡眠定时及确认后清理本书录音。

## Capabilities

### New Capabilities

- `listening-management`：个人收听中的可变计划、历史、定时和存储管理。

### Modified Capabilities

- `continuous-chapter-listening` 在 `unify-directory-and-listening-queue` 的目录和队列分工上扩展按需切播、制作计划及自动接播。归档时先合入前一变更，再同步本变更。

## Impact

涉及 React 工作台、全局播放器、Tauri 命令与事件、SQLite 批次、音频资源和本地应用状态。保留已有项目、录音与人工修正；无需新服务。
